/**
 * Everything the dashboard reads, in one file.
 *
 * WHAT THIS FILE DOES
 * Server-side queries against the same SQLite database the CLIs write. It
 * imports `@obs/backend`'s Drizzle schema and client rather than restating
 * either — a dashboard with its own idea of what a column means is a dashboard
 * that will eventually disagree with the pipeline and be believed.
 *
 * WHY IT READS THE DATABASE AND NOT AN HTTP API
 * The backend exposes exactly one route, `POST /ingest`, and everything else is
 * a CLI. Adding read endpoints only for the dashboard would mean a second place
 * where "what is an anomaly" is defined, for no gain: this runs on the same
 * machine, against the same file, in a server component. If the dashboard ever
 * needs to run somewhere else, that is when the API earns its keep.
 *
 * WHY EVERY FUNCTION IS READ-ONLY
 * The dashboard shows what the pipeline concluded. It does not classify,
 * correlate, dismiss or re-run anything. That is not a limitation to fix later
 * — `pnpm detect`, `pnpm classify` and `pnpm correlate` are separate commands
 * precisely because each one spends something, and a button that quietly spends
 * quota is how a free tier gets exhausted by a page refresh.
 *
 * EVERY READ IS SCOPED TO ONE PROJECT
 * Each export takes a `ProjectScope` first and filters every tenant table on
 * `project_id`, including the child reads (correlation, hypothesis, calls,
 * alerts, samples, series), so each is safe on its own and not only "after the
 * caller checked the anomaly". A by-id read of another project's row answers
 * null, which the page turns into a 404: never a hint that the id exists.
 */

import { and, desc, eq, gte, inArray, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { db } from "./db";
import {
  alerts,
  anomalies,
  correlations,
  hypotheses,
  llmCalls,
  logs,
  metricsRollup,
} from "@obs/backend/src/db/schema";
import type { AnomalyStatus, AnomalyTrigger, ProjectScope, Severity } from "@obs/shared";
import type { RollupPoint } from "./chart";
import type { ServiceRow } from "./services";
import { sinceOptions, type AnomalyFilters } from "./filters";

export interface AnomalyRow {
  id: string;
  service: string;
  detectedAt: Date;
  windowStart: Date;
  windowEnd: Date;
  triggers: AnomalyTrigger[];
  severity: Severity | null;
  summary: string | null;
  isRealIncident: boolean | null;
  affectedArea: string | null;
  /** Set by the injection guard before Tier 2 calls a model; null until scanned. */
  injectionSuspected: boolean | null;
  injectionEvidence: string | null;
  status: AnomalyStatus;
}

export interface CorrelationRow {
  suspectedCommitSha: string | null;
  confidence: number;
  reasoning: string;
  implicatedFiles: string[];
  createdAt: Date;
}

export interface HypothesisRow {
  explainsTheFailure: boolean;
  rootCause: string;
  suggestedFix: string;
  confidence: number;
  /** Always false. The agent diagnoses; a human decides. */
  applied: boolean;
  createdAt: Date;
}

export interface LlmCallRow {
  agent: string;
  provider: string;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  latencyMs: number;
  repairAttempts: number;
  succeeded: boolean;
  createdAt: Date;
}

const ANOMALY_COLUMNS = {
  id: anomalies.id,
  service: anomalies.service,
  detectedAt: anomalies.detectedAt,
  windowStart: anomalies.windowStart,
  windowEnd: anomalies.windowEnd,
  triggers: anomalies.triggers,
  severity: anomalies.severity,
  summary: anomalies.summary,
  isRealIncident: anomalies.isRealIncident,
  affectedArea: anomalies.affectedArea,
  injectionSuspected: anomalies.injectionSuspected,
  injectionEvidence: anomalies.injectionEvidence,
  status: anomalies.status,
};

const hasSilence = sql`exists (
  select 1 from json_each(${anomalies.triggers})
  where json_extract(json_each.value, '$.kind') = 'service_silent'
)`;

function filterConditions(filters: AnomalyFilters, now: Date): SQL[] {
  const conditions: SQL[] = [];
  if (filters.service) conditions.push(eq(anomalies.service, filters.service));
  if (filters.severity) conditions.push(eq(anomalies.severity, filters.severity));
  if (filters.status) conditions.push(eq(anomalies.status, filters.status));

  switch (filters.verdict) {
    case "real":
      conditions.push(eq(anomalies.isRealIncident, true));
      break;
    case "dismissed":
      conditions.push(eq(anomalies.isRealIncident, false));
      break;
    case "unclassified":
      conditions.push(isNull(anomalies.severity));
      break;
    case "silent":
      conditions.push(hasSilence);
      break;
    case "injection":
      conditions.push(sql`${anomalies.injectionSuspected} = 1`);
      break;
    case null:
      break;
  }

  const minutes = sinceOptions[filters.since];
  if (minutes !== null) {
    conditions.push(gte(anomalies.detectedAt, new Date(now.getTime() - minutes * 60_000)));
  }

  if (filters.q) {
    // LIKE wildcards in the user's text are escaped, so "50%" means fifty percent.
    const escaped = filters.q.replace(/[\\%_]/g, (c) => `\\${c}`);
    const pattern = `%${escaped}%`;
    const match = or(
      sql`${anomalies.summary} like ${pattern} escape '\\'`,
      sql`${anomalies.service} like ${pattern} escape '\\'`,
      sql`${anomalies.id} like ${`${escaped}%`} escape '\\'`,
    );
    if (match) conditions.push(match);
  }

  return conditions;
}

/** Newest first — an on-call view is always "what just happened". */
export async function listAnomalies(
  scope: ProjectScope,
  filters: AnomalyFilters | null = null,
  limit = 100,
  now: Date = new Date(),
): Promise<AnomalyRow[]> {
  const conditions = filters ? filterConditions(filters, now) : [];
  return db
    .select(ANOMALY_COLUMNS)
    .from(anomalies)
    .where(and(eq(anomalies.projectId, scope.projectId), ...conditions))
    .orderBy(desc(anomalies.detectedAt))
    .limit(limit) as Promise<AnomalyRow[]>;
}

/** Every service that has ever raised an anomaly — the filter's options. */
export async function listServices(scope: ProjectScope): Promise<string[]> {
  const rows = await db
    .selectDistinct({ service: anomalies.service })
    .from(anomalies)
    .where(eq(anomalies.projectId, scope.projectId))
    .orderBy(anomalies.service);
  return rows.map((row) => row.service);
}

/**
 * Service-wide per-minute rollups in [from, to) — what the charts draw.
 *
 * The same rows Tier 1 reads, so the chart shows what the detectors measured.
 * They can understate a minute that received late logs (see the rollup
 * staleness note in CODEBASE.md §19); the evidence packet counts from raw logs
 * and is the authority on exact numbers.
 */
export async function getSeries(
  scope: ProjectScope,
  service: string,
  from: Date,
  to: Date,
): Promise<RollupPoint[]> {
  return db
    .select({
      bucketStart: metricsRollup.bucketStart,
      requestCount: metricsRollup.requestCount,
      errorCount: metricsRollup.errorCount,
      p95Ms: metricsRollup.p95Ms,
    })
    .from(metricsRollup)
    .where(
      and(
        eq(metricsRollup.projectId, scope.projectId),
        eq(metricsRollup.service, service),
        eq(metricsRollup.endpoint, ""),
        gte(metricsRollup.bucketStart, from),
        lt(metricsRollup.bucketStart, to),
      ),
    )
    .orderBy(metricsRollup.bucketStart);
}

/**
 * `getSeries` for many windows in ONE query: the anomaly list draws a
 * sparkline per row, and a query per row was up to 100 reads per render, every
 * 30 s per open tab. The windows go in as a VALUES list and are joined against
 * the rollup's (project, service, endpoint, bucket) index, so each window still
 * reads only its own minutes. Result i belongs to windows[i].
 */
export async function getSeriesMany(
  scope: ProjectScope,
  windows: readonly { service: string; from: Date; to: Date }[],
): Promise<RollupPoint[][]> {
  const out: RollupPoint[][] = windows.map(() => []);
  if (windows.length === 0) return out;

  const values = sql.join(
    windows.map((w, i) => sql`(${i}, ${w.service}, ${w.from.getTime()}, ${w.to.getTime()})`),
    sql`, `,
  );
  const rows = db.all<{ i: number; bucketStart: number; requestCount: number; errorCount: number; p95Ms: number }>(sql`
    with w(i, service, f, t) as (values ${values})
    select w.i as i, m.bucket_start as bucketStart, m.request_count as requestCount,
           m.error_count as errorCount, m.p95_ms as p95Ms
    from w join ${metricsRollup} m
      on m.project_id = ${scope.projectId} and m.service = w.service and m.endpoint = ''
     and m.bucket_start >= w.f and m.bucket_start < w.t
    order by w.i, m.bucket_start`);

  for (const row of rows) {
    out[Number(row.i)]!.push({
      bucketStart: new Date(Number(row.bucketStart)),
      requestCount: row.requestCount,
      errorCount: row.errorCount,
      p95Ms: row.p95Ms,
    });
  }
  return out;
}

export interface AlertRow {
  reason: string;
  channel: string;
  succeeded: boolean;
  error: string | null;
  createdAt: Date;
}

/**
 * Every alert attempt for this anomaly. Returns [] on a database created
 * before the alerts table existed, rather than failing the whole page.
 */
export async function getAlerts(scope: ProjectScope, anomalyId: string): Promise<AlertRow[]> {
  try {
    return await db
      .select({
        reason: alerts.reason,
        channel: alerts.channel,
        succeeded: alerts.succeeded,
        error: alerts.error,
        createdAt: alerts.createdAt,
      })
      .from(alerts)
      .where(and(eq(alerts.projectId, scope.projectId), eq(alerts.anomalyId, anomalyId)))
      .orderBy(alerts.createdAt);
  } catch {
    return [];
  }
}

/** Null when the id does not exist OR belongs to another project; the two are indistinguishable on purpose. */
export async function getAnomaly(scope: ProjectScope, id: string): Promise<AnomalyRow | null> {
  const [row] = await db
    .select(ANOMALY_COLUMNS)
    .from(anomalies)
    .where(and(eq(anomalies.projectId, scope.projectId), eq(anomalies.id, id)));
  return (row as AnomalyRow | undefined) ?? null;
}

export async function getCorrelation(scope: ProjectScope, anomalyId: string): Promise<CorrelationRow | null> {
  const [row] = await db
    .select({
      suspectedCommitSha: correlations.suspectedCommitSha,
      confidence: correlations.confidence,
      reasoning: correlations.reasoning,
      implicatedFiles: correlations.implicatedFiles,
      createdAt: correlations.createdAt,
    })
    .from(correlations)
    .where(and(eq(correlations.projectId, scope.projectId), eq(correlations.anomalyId, anomalyId)))
    .orderBy(desc(correlations.createdAt))
    .limit(1);

  return (row as CorrelationRow | undefined) ?? null;
}

export async function getHypothesis(scope: ProjectScope, anomalyId: string): Promise<HypothesisRow | null> {
  const [row] = await db
    .select({
      explainsTheFailure: hypotheses.explainsTheFailure,
      rootCause: hypotheses.rootCause,
      suggestedFix: hypotheses.suggestedFix,
      confidence: hypotheses.confidence,
      applied: hypotheses.applied,
      createdAt: hypotheses.createdAt,
    })
    .from(hypotheses)
    .where(and(eq(hypotheses.projectId, scope.projectId), eq(hypotheses.anomalyId, anomalyId)))
    .orderBy(desc(hypotheses.createdAt))
    .limit(1);

  return (row as HypothesisRow | undefined) ?? null;
}

/**
 * Every model call made about this anomaly, oldest first.
 *
 * Shown per anomaly rather than only in aggregate because the cost claim this
 * project makes is per incident: one anomaly, one classification, at most one
 * correlation. A page that showed only a total would hide a stage that ran
 * three times.
 */
export async function getLlmCalls(scope: ProjectScope, anomalyId: string): Promise<LlmCallRow[]> {
  return db
    .select({
      agent: llmCalls.agent,
      provider: llmCalls.provider,
      model: llmCalls.model,
      inputTokens: llmCalls.inputTokens,
      outputTokens: llmCalls.outputTokens,
      latencyMs: llmCalls.latencyMs,
      repairAttempts: llmCalls.repairAttempts,
      succeeded: llmCalls.succeeded,
      createdAt: llmCalls.createdAt,
    })
    .from(llmCalls)
    .where(and(eq(llmCalls.projectId, scope.projectId), eq(llmCalls.anomalyId, anomalyId)))
    .orderBy(llmCalls.createdAt) as Promise<LlmCallRow[]>;
}

export interface Funnel {
  anomalies: number;
  classified: number;
  realIncidents: number;
  dismissed: number;
  correlated: number;
  attributed: number;
  diagnosed: number;
}

/**
 * The funnel, which is the number the whole two-tier design is argued from.
 *
 * Every anomaly not in `classified` is a model call that never happened, and
 * every dismissed one is a correlation that never happened. Putting it at the
 * top of the page makes the argument visible without reading a document.
 */
export async function getFunnel(scope: ProjectScope): Promise<Funnel> {
  const [counts] = await db
    .select({
      anomalies: sql<number>`count(*)`,
      classified: sql<number>`sum(case when ${anomalies.severity} is not null then 1 else 0 end)`,
      realIncidents: sql<number>`sum(case when ${anomalies.isRealIncident} = 1 then 1 else 0 end)`,
      dismissed: sql<number>`sum(case when ${anomalies.isRealIncident} = 0 then 1 else 0 end)`,
    })
    .from(anomalies)
    .where(eq(anomalies.projectId, scope.projectId));

  const [correlated] = await db
    .select({
      correlated: sql<number>`count(*)`,
      attributed: sql<number>`sum(case when ${correlations.suspectedCommitSha} is not null then 1 else 0 end)`,
    })
    .from(correlations)
    .where(eq(correlations.projectId, scope.projectId));

  const [diagnosed] = await db
    .select({ n: sql<number>`count(*)` })
    .from(hypotheses)
    .where(eq(hypotheses.projectId, scope.projectId));

  return {
    anomalies: counts?.anomalies ?? 0,
    classified: counts?.classified ?? 0,
    realIncidents: counts?.realIncidents ?? 0,
    dismissed: counts?.dismissed ?? 0,
    correlated: correlated?.correlated ?? 0,
    attributed: correlated?.attributed ?? 0,
    diagnosed: diagnosed?.n ?? 0,
  };
}

export interface WindowSample {
  timestamp: Date;
  level: string;
  message: string;
  endpoint: string | null;
  statusCode: number | null;
}

/**
 * A few raw log lines from the window, error-level first.
 *
 * Deliberately a small sample and not the evidence packet. The packet is what
 * the MODEL saw and is reproduced verbatim elsewhere on the page; this is here
 * so a reader can see the underlying data was real, without scrolling past two
 * thousand lines to reach the verdict.
 */
export async function getWindowSample(
  scope: ProjectScope,
  service: string,
  windowStart: Date,
  windowEnd: Date,
  limit = 12,
): Promise<WindowSample[]> {
  const rows = await db
    .select({
      timestamp: logs.timestamp,
      level: logs.level,
      message: logs.message,
      metadata: logs.metadata,
    })
    .from(logs)
    .where(
      and(
        eq(logs.projectId, scope.projectId),
        eq(logs.service, service),
        gte(logs.timestamp, windowStart),
        lt(logs.timestamp, windowEnd),
        inArray(logs.level, ["error", "fatal", "warn"]),
      ),
    )
    .limit(limit);

  return rows.map((row) => {
    const meta = (row.metadata ?? {}) as { endpoint?: string; statusCode?: number };
    return {
      timestamp: row.timestamp,
      level: row.level,
      message: row.message,
      endpoint: meta.endpoint ?? null,
      statusCode: meta.statusCode ?? null,
    };
  });
}

// --- cost --------------------------------------------------------------------

export interface UsageGroup {
  key: string;
  calls: number;
  /** `1 + repairAttempts` per call — what the provider actually counted. */
  requests: number;
  failed: number;
  repairs: number;
  inputTokens: number;
  outputTokens: number;
  avgLatencyMs: number;
}

export interface DayUsage {
  /** YYYY-MM-DD, UTC. */
  day: string;
  requests: number;
  failed: number;
}

export interface TodayUsage {
  provider: string;
  model: string;
  requests: number;
}

export interface CostSummary {
  total: UsageGroup;
  byAgent: UsageGroup[];
  byModel: UsageGroup[];
  byDay: DayUsage[];
  today: TodayUsage[];
  /** Anomalies that cost at least one call, and how many Tier 1 raised in all. */
  anomaliesWithCalls: number;
  anomaliesTotal: number;
}

const usageColumns = {
  calls: sql<number>`count(*)`,
  requests: sql<number>`coalesce(sum(1 + ${llmCalls.repairAttempts}), 0)`,
  failed: sql<number>`coalesce(sum(case when ${llmCalls.succeeded} = 0 then 1 else 0 end), 0)`,
  repairs: sql<number>`coalesce(sum(${llmCalls.repairAttempts}), 0)`,
  inputTokens: sql<number>`coalesce(sum(${llmCalls.inputTokens}), 0)`,
  outputTokens: sql<number>`coalesce(sum(${llmCalls.outputTokens}), 0)`,
  avgLatencyMs: sql<number>`coalesce(avg(${llmCalls.latencyMs}), 0)`,
};

/**
 * Where the model budget went.
 *
 * Tokens, not currency — every provider in use is a free tier, and a dollar
 * column reading 0.00 would imply a precision that is not there (CODEBASE.md
 * §19). Requests are counted as the provider counts them: a schema repair is
 * a second request, and is charged against the daily quota like the first.
 *
 * `today` is grouped by provider AND model because free-tier quotas are per
 * model — it is the number that says whether the next run will hit a 429.
 */
export async function getCostSummary(
  scope: ProjectScope,
  days = 14,
  now: Date = new Date(),
): Promise<CostSummary> {
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const since = new Date(dayStart.getTime() - (days - 1) * 86_400_000);
  const dayExpr = sql<string>`strftime('%Y-%m-%d', ${llmCalls.createdAt} / 1000, 'unixepoch')`;
  const ours = eq(llmCalls.projectId, scope.projectId);

  const [total] = await db.select({ key: sql<string>`'all'`, ...usageColumns }).from(llmCalls).where(ours);

  const byAgent = await db
    .select({ key: llmCalls.agent, ...usageColumns })
    .from(llmCalls)
    .where(ours)
    .groupBy(llmCalls.agent)
    .orderBy(desc(sql`count(*)`));

  const byModel = await db
    .select({ key: sql<string>`${llmCalls.provider} || ' · ' || ${llmCalls.model}`, ...usageColumns })
    .from(llmCalls)
    .where(ours)
    .groupBy(llmCalls.provider, llmCalls.model)
    .orderBy(desc(sql`count(*)`));

  const dayRows = await db
    .select({ day: dayExpr, requests: usageColumns.requests, failed: usageColumns.failed })
    .from(llmCalls)
    .where(and(ours, gte(llmCalls.createdAt, since)))
    .groupBy(dayExpr);

  // A dense run of days, so a day with no calls is drawn as zero, not skipped.
  const byDayMap = new Map(dayRows.map((row) => [row.day, row]));
  const byDay: DayUsage[] = Array.from({ length: days }, (_, i) => {
    const day = new Date(since.getTime() + i * 86_400_000).toISOString().slice(0, 10);
    const row = byDayMap.get(day);
    return { day, requests: row?.requests ?? 0, failed: row?.failed ?? 0 };
  });

  const today = await db
    .select({ provider: llmCalls.provider, model: llmCalls.model, requests: usageColumns.requests })
    .from(llmCalls)
    .where(and(ours, gte(llmCalls.createdAt, dayStart)))
    .groupBy(llmCalls.provider, llmCalls.model)
    .orderBy(desc(usageColumns.requests));

  const [withCalls] = await db
    .select({ n: sql<number>`count(distinct ${llmCalls.anomalyId})` })
    .from(llmCalls)
    .where(ours);
  const [anomalyTotal] = await db
    .select({ n: sql<number>`count(*)` })
    .from(anomalies)
    .where(eq(anomalies.projectId, scope.projectId));

  const empty: UsageGroup = {
    key: "all", calls: 0, requests: 0, failed: 0, repairs: 0, inputTokens: 0, outputTokens: 0, avgLatencyMs: 0,
  };

  return {
    total: total ?? empty,
    byAgent,
    byModel,
    byDay,
    today,
    anomaliesWithCalls: withCalls?.n ?? 0,
    anomaliesTotal: anomalyTotal?.n ?? 0,
  };
}

// --- first run -----------------------------------------------------------------

export interface IngestService {
  service: string;
  lastLogAt: Date;
  /** Log lines in the last hour, from the rollup. Null until detection has run once. */
  linesLastHour: number | null;
}

/**
 * Which services have sent logs, newest first. Only called when there are no
 * anomalies yet, so it never runs on a long-lived busy system.
 *
 * shortcut: the per-service last-log read scans the (service, timestamp)
 * index, which is fine until a system with zero anomalies has tens of millions
 * of lines; upgrade by reading the newest rollup bucket per service instead.
 */
export async function getIngestStatus(
  scope: ProjectScope,
  now: Date = new Date(),
  limit = 50,
): Promise<IngestService[]> {
  const lastSeen = sql<number>`max(${logs.timestamp})`;
  const seen = await db
    .select({ service: logs.service, lastLogAt: lastSeen })
    .from(logs)
    .where(eq(logs.projectId, scope.projectId))
    .groupBy(logs.service)
    .orderBy(desc(lastSeen))
    .limit(limit);
  if (seen.length === 0) return [];

  const rolled = await db
    .select({ service: metricsRollup.service, lines: sql<number>`sum(${metricsRollup.requestCount})` })
    .from(metricsRollup)
    .where(
      and(
        eq(metricsRollup.projectId, scope.projectId),
        eq(metricsRollup.endpoint, ""),
        gte(metricsRollup.bucketStart, new Date(now.getTime() - 3_600_000)),
      ),
    )
    .groupBy(metricsRollup.service);
  const lines = new Map(rolled.map((row) => [row.service, row.lines]));

  return seen.map((row) => ({
    service: row.service,
    lastLogAt: new Date(row.lastLogAt),
    linesLastHour: lines.get(row.service) ?? null,
  }));
}

// --- services overview ---------------------------------------------------------

/**
 * Every service that has logged, with the numbers that say whether it is
 * healthy: how recently it spoke, its last hour of lines and errors, and how
 * many anomalies are still open. Built on `getIngestStatus` (last log and
 * lines) plus two small grouped reads.
 *
 * Capped at 100 services; ordering is the page's job (`sortServices`).
 */
export async function getServiceOverview(
  scope: ProjectScope,
  now: Date = new Date(),
  limit = 100,
): Promise<ServiceRow[]> {
  const base = await getIngestStatus(scope, now, limit);
  if (base.length === 0) return [];

  const errors = await db
    .select({ service: metricsRollup.service, errors: sql<number>`sum(${metricsRollup.errorCount})` })
    .from(metricsRollup)
    .where(
      and(
        eq(metricsRollup.projectId, scope.projectId),
        eq(metricsRollup.endpoint, ""),
        gte(metricsRollup.bucketStart, new Date(now.getTime() - 3_600_000)),
      ),
    )
    .groupBy(metricsRollup.service);
  const errorsByService = new Map(errors.map((row) => [row.service, row.errors]));

  const open = await db
    .select({ service: anomalies.service, n: sql<number>`count(*)` })
    .from(anomalies)
    .where(and(eq(anomalies.projectId, scope.projectId), sql`${anomalies.status} != 'resolved'`))
    .groupBy(anomalies.service);
  const openByService = new Map(open.map((row) => [row.service, row.n]));

  return base.map((row) => ({
    service: row.service,
    lastLogAt: row.lastLogAt,
    linesLastHour: row.linesLastHour,
    errorsLastHour: row.linesLastHour === null ? null : (errorsByService.get(row.service) ?? 0),
    openAnomalies: openByService.get(row.service) ?? 0,
  }));
}
