/**
 * Tier 2 evidence — loading, from the database, what the classifier will read.
 *
 * WHAT THIS FILE DOES
 * Runs the queries that fill a `ClassificationInput` for one anomaly, and
 * renders it through the pure `context.ts`. It reads; it never writes, calls a
 * model or reads the environment.
 *
 * WHY IT IS NOT IN classify.ts
 * The dashboard shows the exact packet the model saw, rebuilt from this code so
 * the two cannot drift. Inside Next it must use its own READ-ONLY connection,
 * and `classify.ts` imports `db/client.ts` (which opens, and migrates, a
 * writable one on import) and the LLM providers. So every function here takes
 * the handle as a parameter, and this file's import graph must never reach
 * `db/client.ts`, `llm/` or `env.ts`. Keep it that way.
 *
 * PROJECTS
 * Every query filters on the anomaly's own `project_id` as well as its service.
 * Service names are only unique within a project: two tenants can both run
 * `orders-api`, and without the filter one's packet would count the other's
 * requests and quote the other's log lines to the model. The project never
 * appears in the packet itself; the rendered text is byte-identical to the
 * single-project version (the golden cases embed it).
 *
 * FIVE QUERIES PER ANOMALY, RUN IN PARALLEL
 *   loadMetrics          totals — percentiles from rollups, counts from logs
 *   loadTimeline         the window minute by minute
 *   loadEndpointMetrics  per-path latency and error counts
 *   loadSignatures       error signatures grouped with counts, in SQL
 *   loadLogLines         raw lines, error/warn and info separately
 *
 * THE ONE DELIBERATE DEPARTURE FROM "DETECTION READS AGGREGATES"
 * Counts come from the raw log table, not the rollups. Logs arriving for an
 * already-aggregated minute can leave that bucket stale until the next rollup.
 * Tier 1 tolerates it — it compares shapes, and an understated count still
 * clears a 3σ bar. A prompt cannot: telling a model "67 errors" directly above
 * a signature table listing 351 occurrences hands it contradictory evidence and
 * invites it to reconcile the two by guessing. That was observed, not assumed.
 *
 * ROW SCAN CAPS
 * 2000 rows of each kind per anomaly, purely to give the sampler a window to
 * spread across. The caps are EQUAL for a reason learned the hard way: healthy
 * rows were once capped ten times lower, which covered the first twenty-five
 * seconds of a busy window and silently discarded every announcement made after
 * it — including the line saying the incident had ended.
 */

import { and, asc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import type { LogLevel, ProjectScope } from "@obs/shared";
import { anomalies, logs, metricsRollup } from "../db/schema";
import type { Db } from "../db/types";
import { mean } from "../detection/stats";
import {
  renderClassificationContext,
  type ClassificationInput,
  type ContextLogLine,
  type ContextSignature,
} from "./context";

/** Sentinel endpoint for service-wide rollup rows. */
const SERVICE_LEVEL = "";

/**
 * Upper bound on rows pulled per anomaly. The prompt only ever shows ~20 of
 * these; the rest exist so the sampler has a window to spread across.
 *
 * The caps are equal for a reason learned the hard way. Healthy rows were
 * originally capped an order of magnitude lower, on the assumption that
 * routine traffic is interchangeable and a handful is as good as a thousand.
 * It is not: service narration — deploy banners, "rollout complete", batch job
 * start and finish lines — is info-level, and those are the lines that explain
 * a window. A 200-row cap on a service handling 240 requests a minute covered
 * the first twenty-five seconds and silently discarded every announcement made
 * after that, including the one saying the incident had ended.
 *
 * Above the cap the scan still takes the earliest rows, biasing the sample
 * toward the start of the window. Accepted: the aggregate counts and signature
 * table carry the shape, and the raw lines are illustrative.
 */
const MAX_ERROR_ROWS_SCANNED = 2000;
const MAX_HEALTHY_ROWS_SCANNED = 2000;

/** The anomaly columns evidence is built from. `projectId` scopes every query. */
export interface EvidenceAnomaly {
  id: string;
  projectId: number;
  service: string;
  windowStart: Date;
  windowEnd: Date;
  triggers: ClassificationInput["triggers"];
}

/** Select list for an `EvidenceAnomaly`, shared with classify.ts's pending query. */
export const evidenceColumns = {
  id: anomalies.id,
  projectId: anomalies.projectId,
  service: anomalies.service,
  windowStart: anomalies.windowStart,
  windowEnd: anomalies.windowEnd,
  triggers: anomalies.triggers,
};

/** Which rows a query may read: one service of one project, over one window. */
interface Window {
  projectId: number;
  service: string;
  windowStart: Date;
  windowEnd: Date;
}

/**
 * Window metrics for the prompt.
 *
 * Counts come from the log table (see the header); latency percentiles still
 * come from the rollups — per-minute percentiles are the only place they
 * exist, and averaging them matches how Tier 1 read them.
 */
async function loadMetrics(db: Db, w: Window): Promise<ClassificationInput["metrics"]> {
  const [buckets, [counts]] = await Promise.all([
    db
      .select({
        p50Ms: metricsRollup.p50Ms,
        p95Ms: metricsRollup.p95Ms,
        p99Ms: metricsRollup.p99Ms,
      })
      .from(metricsRollup)
      .where(
        and(
          eq(metricsRollup.projectId, w.projectId),
          eq(metricsRollup.service, w.service),
          eq(metricsRollup.endpoint, SERVICE_LEVEL),
          gte(metricsRollup.bucketStart, w.windowStart),
          lt(metricsRollup.bucketStart, w.windowEnd),
        ),
      ),
    db
      .select({
        // Every log entry in this system represents one handled request —
        // the same definition the rollup worker accumulates on.
        requestCount: sql<number>`count(*)`,
        errorCount: sql<number>`sum(case when ${logs.level} in ('error', 'fatal') then 1 else 0 end)`,
      })
      .from(logs)
      .where(
        and(
          eq(logs.projectId, w.projectId),
          eq(logs.service, w.service),
          gte(logs.timestamp, w.windowStart),
          lt(logs.timestamp, w.windowEnd),
        ),
      ),
  ]);

  return {
    requestCount: counts?.requestCount ?? 0,
    errorCount: counts?.errorCount ?? 0,
    p50Ms: Math.round(mean(buckets.map((b) => b.p50Ms))),
    p95Ms: Math.round(mean(buckets.map((b) => b.p95Ms))),
    p99Ms: Math.round(mean(buckets.map((b) => b.p99Ms))),
  };
}

/**
 * The window minute by minute.
 *
 * Same service-wide rollup rows `loadMetrics` reads, kept in sequence instead
 * of collapsed into totals. Whether an incident is growing, steady or already
 * over is the single most decision-relevant thing about it, and averaging the
 * window destroys exactly that.
 */
async function loadTimeline(db: Db, w: Window): Promise<ClassificationInput["timeline"]> {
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
        eq(metricsRollup.projectId, w.projectId),
        eq(metricsRollup.service, w.service),
        eq(metricsRollup.endpoint, SERVICE_LEVEL),
        gte(metricsRollup.bucketStart, w.windowStart),
        lt(metricsRollup.bucketStart, w.windowEnd),
      ),
    )
    .orderBy(asc(metricsRollup.bucketStart));
}

/**
 * Per-endpoint latency, read from the rollup rows the worker already writes.
 *
 * This is what separates "the service is slow" from "one background path is
 * slow and users are fine" — two windows with an identical service-wide p95
 * and completely different verdicts.
 */
async function loadEndpointMetrics(db: Db, w: Window): Promise<ClassificationInput["endpoints"]> {
  const rows = await db
    .select({
      endpoint: metricsRollup.endpoint,
      requestCount: sql<number>`sum(${metricsRollup.requestCount})`,
      errorCount: sql<number>`sum(${metricsRollup.errorCount})`,
      // Mean of per-minute p95s, matching how the service-wide figure is read.
      p95Ms: sql<number>`avg(${metricsRollup.p95Ms})`,
    })
    .from(metricsRollup)
    .where(
      and(
        eq(metricsRollup.projectId, w.projectId),
        eq(metricsRollup.service, w.service),
        // Exclude the service-wide sentinel row; it is reported separately.
        sql`${metricsRollup.endpoint} <> ${SERVICE_LEVEL}`,
        gte(metricsRollup.bucketStart, w.windowStart),
        lt(metricsRollup.bucketStart, w.windowEnd),
      ),
    )
    .groupBy(metricsRollup.endpoint);

  return rows.map((row) => ({
    endpoint: row.endpoint,
    requestCount: row.requestCount,
    errorCount: row.errorCount,
    p95Ms: Math.round(row.p95Ms),
  }));
}

async function loadSignatures(db: Db, w: Window): Promise<ContextSignature[]> {
  const rows = await db
    .select({
      signature: logs.errorSignature,
      occurrences: sql<number>`count(*)`,
      // An arbitrary but stable representative of the group.
      sampleMessage: sql<string>`min(${logs.message})`,
    })
    .from(logs)
    .where(
      and(
        eq(logs.projectId, w.projectId),
        eq(logs.service, w.service),
        gte(logs.timestamp, w.windowStart),
        lt(logs.timestamp, w.windowEnd),
        sql`${logs.errorSignature} is not null`,
      ),
    )
    .groupBy(logs.errorSignature);

  return rows
    .filter((row): row is typeof row & { signature: string } => row.signature !== null)
    .map((row) => ({
      signature: row.signature,
      occurrences: row.occurrences,
      sampleMessage: row.sampleMessage,
    }));
}

/**
 * Raw lines, earliest first. Rows with equal timestamps come back in rowid
 * order because the logs index ends `(…, service, timestamp)`; the sampler and
 * the golden cases depend on that tie order.
 */
async function loadLogLines(
  db: Db,
  w: Window,
  levels: readonly LogLevel[],
  limit: number,
): Promise<ContextLogLine[]> {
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
        eq(logs.projectId, w.projectId),
        eq(logs.service, w.service),
        inArray(logs.level, [...levels]),
        gte(logs.timestamp, w.windowStart),
        lt(logs.timestamp, w.windowEnd),
      ),
    )
    .orderBy(asc(logs.timestamp))
    .limit(limit);

  return rows.map((row) => ({
    timestamp: row.timestamp,
    level: row.level,
    message: row.message,
    endpoint: row.metadata.endpoint,
    statusCode: row.metadata.statusCode,
  }));
}

/** Assemble everything the classifier sees for one anomaly, from its own project only. */
export async function buildClassificationInput(
  db: Db,
  anomaly: EvidenceAnomaly,
): Promise<ClassificationInput> {
  const w: Window = anomaly;

  const [metrics, timeline, endpoints, signatures, errorLines, healthyLines] = await Promise.all([
    loadMetrics(db, w),
    loadTimeline(db, w),
    loadEndpointMetrics(db, w),
    loadSignatures(db, w),
    loadLogLines(db, w, ["error", "fatal", "warn"], MAX_ERROR_ROWS_SCANNED),
    loadLogLines(db, w, ["info"], MAX_HEALTHY_ROWS_SCANNED),
  ]);

  return {
    service: anomaly.service,
    windowStart: anomaly.windowStart,
    windowEnd: anomaly.windowEnd,
    triggers: anomaly.triggers,
    metrics,
    timeline,
    endpoints,
    signatures,
    logLines: [...errorLines, ...healthyLines],
    // One log entry per request, so the sample was drawn from exactly these.
    totalLogLines: metrics.requestCount,
  };
}

export interface RenderedContext {
  anomalyId: string;
  service: string;
  context: string;
}

/**
 * The evidence packet for one anomaly of one project, or null when the anomaly
 * does not exist OR belongs to another project. The two are deliberately
 * indistinguishable: a caller must not learn that another tenant's id exists.
 */
export async function renderContextForAnomaly(
  db: Db,
  scope: ProjectScope,
  anomalyId: string,
): Promise<RenderedContext | null> {
  const [anomaly] = await db
    .select(evidenceColumns)
    .from(anomalies)
    .where(and(eq(anomalies.id, anomalyId), eq(anomalies.projectId, scope.projectId)));

  if (!anomaly) return null;

  const input = await buildClassificationInput(db, anomaly);
  return {
    anomalyId: anomaly.id,
    service: anomaly.service,
    context: renderClassificationContext(input),
  };
}
