/**
 * The detection engine — everything the pure detectors deliberately do not do.
 *
 * WHAT THIS FILE DOES
 * Decides which window to examine, loads the statistics for it, hands them to
 * `runDetectors`, and persists whatever fired. It contains NO detection logic
 * of its own, which is what keeps the provable part provable.
 *
 *     engine.ts  ─── loads ──▶  detectors.ts (pure)  ─── triggers ──▶  engine.ts
 *        │                                                                 │
 *     database                                                          database
 *
 * HOW THE WINDOW IS CHOSEN
 * The window ends at the most recent closed minute PRESENT IN THE ROLLUPS,
 * not at `Date.now()`. That way detection and the rollup worker cannot disagree
 * about where "now" is — otherwise a slow rollup would make every run examine a
 * window with no data in it. It is chosen PER PROJECT, from that project's own
 * newest rollup, so one project's fresh traffic never slides another project's
 * window past its data. Self-hosted there is one project and this is the
 * newest minute anywhere, as it always was.
 *
 *   window   = the 5 minutes before that point
 *   baseline = the 60 minutes before the window, with a 1-minute gap so the
 *              window's own data cannot leak into the baseline it is judged
 *              against and quietly raise its own bar
 *
 * PER (PROJECT, SERVICE), IN ORDER
 * A service name is unique only within its project, so every read below is
 * filtered by both, and so is the merge lookup: two projects that both run an
 * "api" never share a baseline, a signature history or an anomaly.
 *
 *   1. Load the baseline. If under 30 minutes exist, SKIP and say so — on a
 *      service with no history every signature is novel and every number
 *      unusual, so running detectors early produces a burst of meaningless
 *      anomalies the moment the system starts.
 *   2. Load window stats: counts and percentiles from the rollups, error
 *      signatures from the raw log table.
 *   3. Run the detectors.
 *   4. If anything fired, persist.
 *
 * THE MERGE RULE, WHICH IS WHAT BOUNDS TIER 2'S COST
 * A sustained incident fires on EVERY run. Rather than creating a new anomaly
 * each time, a recent anomaly whose window ended within the merge gap is
 * extended. Without this a ten-minute outage would produce a wall of
 * near-identical rows — and one duplicated LLM call for each of them.
 *
 * Anomalies with status `open`, `dismissed`, `correlated` or `diagnosed` are
 * mergeable — anything but `resolved`. Dismissed is included because Tier 2
 * dismisses benign patterns and the traffic that produced them usually
 * continues; without it, every subsequent run would buy another model call to
 * reach the same verdict. The latter two, for the reason at MERGEABLE_STATUSES.
 *
 * With one guard: folding into a DISMISSED anomaly is only safe while nothing
 * new has happened. A trigger kind that was not part of what the classifier
 * dismissed is evidence it has not seen, so that starts a fresh anomaly and
 * earns its own verdict — otherwise a real incident beginning shortly after a
 * benign one would silently inherit the dismissal and never be looked at.
 *
 * SILENCE IS A SEPARATE PASS, AND IT RUNS FIRST
 * Before the per-service loop, `runSilenceDetection` asks how long since each
 * (project, service) was last heard from, against the WALL CLOCK. It is the only part of
 * Tier 1 that reads the clock, and the reason is in its own comment. A service
 * it finds silent is skipped by the loop: its window is stale data, and
 * re-judging it every run kept a dead service's incident "firing" forever.
 *
 * WHAT IT DELIBERATELY LEAVES EMPTY
 * `severity`, `summary` and `is_real_incident` are written as NULL. They belong
 * to Tier 2, and an anomaly is a complete, valid record without them — that is
 * the handoff contract between the tiers.
 */

import { and, count, desc, eq, gte, inArray, isNotNull, lt, lte, max } from "drizzle-orm";
import type { AnomalyTrigger, ProjectScope, TriggerKind } from "@obs/shared";
import { db } from "../db/client";
import { anomalies, logs, metricsRollup } from "../db/schema";
import { detectionConfig, type DetectionConfig } from "./config";
import {
  detectSilence,
  runDetectors,
  type BaselineStats,
  type SignatureOccurrence,
  type WindowStats,
} from "./detectors";
import { mean } from "./stats";

const MINUTE_MS = 60_000;
/** Sentinel endpoint for service-wide rollup rows. */
const SERVICE_LEVEL = "";

export type DetectionAction = "created" | "extended" | "none";

export interface ServiceDetectionResult {
  /** The project this service belongs to; a service name alone is not unique. */
  projectId: number;
  service: string;
  windowStart: Date;
  windowEnd: Date;
  triggers: AnomalyTrigger[];
  action: DetectionAction;
  anomalyId: string | null;
  /**
   * Trigger kinds this run added to the anomaly — all of them on `created`,
   * only the new ones on `extended`, none otherwise. An extension that adds
   * nothing is the same incident still firing; callers that print every tick
   * use this to stay quiet about it.
   */
  addedKinds: TriggerKind[];
  /** Set when detection was skipped rather than simply finding nothing. */
  skippedReason?: string;
}

export interface DetectionRunResult {
  /**
   * Each project is judged over its own window (on each service result). This
   * top-level pair is the NEWEST project's window, kept for the CLIs that print
   * one line; with one project it is that project's window, as before.
   */
  windowStart: Date;
  windowEnd: Date;
  services: ServiceDetectionResult[];
  /** Services that have gone quiet. Judged against the wall clock — see below. */
  silent: ServiceDetectionResult[];
}

function floorToMinute(ms: number): number {
  return Math.floor(ms / MINUTE_MS) * MINUTE_MS;
}

/** In-memory identity of a service. The project leads and is all digits, so the first ":" ends it. */
function serviceKey(projectId: number, service: string): string {
  return `${projectId}:${service}`;
}

/** Collapse raw error rows into per-signature counts with one sample message. */
function collectSignatures(
  rows: readonly { errorSignature: string | null; message: string }[],
): Map<string, SignatureOccurrence> {
  const signatures = new Map<string, SignatureOccurrence>();
  for (const row of rows) {
    if (!row.errorSignature) continue;
    const existing = signatures.get(row.errorSignature);
    if (existing) {
      existing.occurrences += 1;
    } else {
      signatures.set(row.errorSignature, {
        occurrences: 1,
        // First raw message seen — what a human needs to read the signature.
        sampleMessage: row.message,
      });
    }
  }
  return signatures;
}

async function loadWindowStats(
  projectId: number,
  service: string,
  windowStart: Date,
  windowEnd: Date,
): Promise<WindowStats> {
  const buckets = await db
    .select({
      requestCount: metricsRollup.requestCount,
      errorCount: metricsRollup.errorCount,
      p95Ms: metricsRollup.p95Ms,
      p99Ms: metricsRollup.p99Ms,
    })
    .from(metricsRollup)
    .where(
      and(
        eq(metricsRollup.projectId, projectId),
        eq(metricsRollup.service, service),
        eq(metricsRollup.endpoint, SERVICE_LEVEL),
        gte(metricsRollup.bucketStart, windowStart),
        lt(metricsRollup.bucketStart, windowEnd),
      ),
    );

  const errorRows = await db
    .select({ errorSignature: logs.errorSignature, message: logs.message })
    .from(logs)
    .where(
      and(
        eq(logs.projectId, projectId),
        eq(logs.service, service),
        isNotNull(logs.errorSignature),
        gte(logs.timestamp, windowStart),
        lt(logs.timestamp, windowEnd),
      ),
    );

  /**
   * Window p95 is the mean of the per-minute p95s rather than the max.
   * Averaging dilutes a single spiking minute across the window, which is an
   * accepted trade-off: Tier 1's job is to be cheap and quiet, and a
   * one-minute blip is exactly the kind of thing that should not page anyone.
   */
  return {
    service,
    minutes: Math.max(buckets.length, 1),
    requestCount: buckets.reduce((sum, b) => sum + b.requestCount, 0),
    errorCount: buckets.reduce((sum, b) => sum + b.errorCount, 0),
    p95Ms: mean(buckets.map((b) => b.p95Ms)),
    p99Ms: mean(buckets.map((b) => b.p99Ms)),
    signatures: collectSignatures(errorRows),
  };
}

async function loadBaselineStats(
  projectId: number,
  service: string,
  baselineStart: Date,
  baselineEnd: Date,
): Promise<BaselineStats> {
  const buckets = await db
    .select({
      errorCount: metricsRollup.errorCount,
      p95Ms: metricsRollup.p95Ms,
    })
    .from(metricsRollup)
    .where(
      and(
        eq(metricsRollup.projectId, projectId),
        eq(metricsRollup.service, service),
        eq(metricsRollup.endpoint, SERVICE_LEVEL),
        gte(metricsRollup.bucketStart, baselineStart),
        lt(metricsRollup.bucketStart, baselineEnd),
      ),
    );

  // Per project: another project's history must never make this one's new error look "seen before".
  const signatureRows = await db
    .selectDistinct({ errorSignature: logs.errorSignature })
    .from(logs)
    .where(
      and(
        eq(logs.projectId, projectId),
        eq(logs.service, service),
        isNotNull(logs.errorSignature),
        gte(logs.timestamp, baselineStart),
        lt(logs.timestamp, baselineEnd),
      ),
    );

  const signatures = new Set<string>();
  for (const row of signatureRows) {
    if (row.errorSignature) signatures.add(row.errorSignature);
  }

  return {
    errorCountsPerMinute: buckets.map((b) => b.errorCount),
    p95PerMinute: buckets.map((b) => b.p95Ms),
    signatures,
    minutes: buckets.length,
  };
}

/** Merge triggers, keeping the newest of each kind. */
function mergeTriggers(
  existing: readonly AnomalyTrigger[],
  incoming: readonly AnomalyTrigger[],
): AnomalyTrigger[] {
  const byKind = new Map<AnomalyTrigger["kind"], AnomalyTrigger>();
  for (const trigger of existing) byKind.set(trigger.kind, trigger);
  for (const trigger of incoming) byKind.set(trigger.kind, trigger);
  return [...byKind.values()];
}

/**
 * Statuses an ongoing window is allowed to fold into.
 *
 * `dismissed` is here because Tier 2 dismisses benign patterns — a deploy
 * restart, a load test — and the traffic that produced them usually keeps
 * going. Without this, every subsequent run would create a fresh anomaly for
 * a pattern already judged benign, and each one would buy another LLM call to
 * reach the same verdict.
 *
 * `correlated` and `diagnosed` are here for the same reason, one stage later.
 * They were once absent, which was invisible while each stage was run by hand
 * and severe once `pnpm watch` ran them on a loop: an incident still firing
 * after correlation opened a NEW anomaly every tick, and each new row was
 * classified, correlated and alerted on again — one ongoing outage paging
 * every thirty seconds and spending a model call each time. An incident that
 * keeps firing is the same incident; its verdict, commit and hypothesis stay
 * attached to the row it is folded into.
 *
 * `resolved` is deliberately absent: a recurrence after someone has closed an
 * incident is a new incident and earns a fresh look.
 */
const MERGEABLE_STATUSES = ["open", "dismissed", "correlated", "diagnosed"] as const;

/**
 * Persist a firing window.
 *
 * A sustained incident fires on every run, so rather than creating a fresh
 * anomaly each time, a recent anomaly whose window ended within the merge gap
 * is extended. Without this a ten-minute outage would produce a wall of
 * near-identical anomalies — and later, a duplicated LLM call for each one.
 * Only the same project's anomalies are candidates for the merge.
 */
async function persistAnomaly(
  projectId: number,
  service: string,
  windowStart: Date,
  windowEnd: Date,
  triggers: AnomalyTrigger[],
  config: DetectionConfig,
): Promise<{ action: DetectionAction; anomalyId: string; addedKinds: TriggerKind[] }> {
  const mergeCutoff = new Date(windowStart.getTime() - config.anomalyMergeGapMinutes * MINUTE_MS);

  const [recentAnomaly] = await db
    .select({
      id: anomalies.id,
      status: anomalies.status,
      windowEnd: anomalies.windowEnd,
      triggers: anomalies.triggers,
    })
    .from(anomalies)
    .where(
      and(
        eq(anomalies.projectId, projectId),
        eq(anomalies.service, service),
        inArray(anomalies.status, [...MERGEABLE_STATUSES]),
        gte(anomalies.windowEnd, mergeCutoff),
      ),
    )
    .orderBy(desc(anomalies.windowEnd))
    .limit(1);

  /**
   * Folding into a dismissed anomaly is only safe while nothing new has
   * happened. A signal that was not part of what the classifier dismissed is
   * evidence it has not seen, so that starts a fresh anomaly and earns its own
   * verdict — otherwise a real incident beginning shortly after a benign one
   * would inherit its dismissal and never be looked at.
   */
  const knownKinds = new Set(recentAnomaly?.triggers.map((trigger) => trigger.kind));
  const openAnomaly =
    recentAnomaly?.status === "dismissed" &&
    triggers.some((trigger) => !knownKinds.has(trigger.kind))
      ? undefined
      : recentAnomaly;

  if (openAnomaly) {
    await db
      .update(anomalies)
      .set({
        windowEnd: windowEnd > openAnomaly.windowEnd ? windowEnd : openAnomaly.windowEnd,
        triggers: mergeTriggers(openAnomaly.triggers, triggers),
        detectedAt: new Date(),
      })
      .where(and(eq(anomalies.id, openAnomaly.id), eq(anomalies.projectId, projectId)));

    const addedKinds = triggers.map((t) => t.kind).filter((kind) => !knownKinds.has(kind));
    return { action: "extended", anomalyId: openAnomaly.id, addedKinds };
  }

  const [created] = await db
    .insert(anomalies)
    .values({
      detectedAt: new Date(),
      projectId,
      windowStart,
      windowEnd,
      service,
      triggers,
      status: "open",
    })
    .returning({ id: anomalies.id });

  if (!created) throw new Error("failed to insert anomaly");
  return { action: "created", anomalyId: created.id, addedKinds: triggers.map((t) => t.kind) };
}

/**
 * Run detection across every (project, service) that has rollup data.
 *
 * Each project's window ends at the most recent *closed* minute present in
 * THAT project's rollups rather than at `Date.now()`, so detection and the
 * rollup worker cannot disagree about where "now" is. `scope` narrows the run
 * to one project; without it every project is judged (self-hosted: project 1).
 */
export async function runDetection(
  options: { config?: DetectionConfig; now?: Date; skipSilence?: boolean; scope?: ProjectScope } = {},
): Promise<DetectionRunResult> {
  const config = options.config ?? detectionConfig;
  const scopeId = options.scope?.projectId;

  /**
   * Silence first, and silent services are skipped below.
   *
   * A project's window ends at its newest rollup. When every service of a
   * project has stopped logging, that rollup is the dead service's own last
   * minute, so the detectors re-examined the same frozen five minutes on every
   * run and kept "extending" an incident from data that would never change —
   * an outage reported as ongoing errors long after there were no requests at
   * all. Once a service is silent, silence is the finding; its stale window is
   * not. Keyed by project too: project B's "api" going quiet must not skip A's.
   */
  const silent = options.skipSilence
    ? []
    : await runSilenceDetection(options.now ?? new Date(), config, scopeId);
  const silentServices = new Set(silent.map((result) => serviceKey(result.projectId, result.service)));

  // One anchor per project, for every project even when scoped: the staleness
  // bound below is measured against the newest project's data.
  // instance-wide: enumerates projects; each is then judged only on its own rows.
  const anchors = await db
    .select({ projectId: metricsRollup.projectId, latest: max(metricsRollup.bucketStart) })
    .from(metricsRollup)
    .groupBy(metricsRollup.projectId)
    .orderBy(metricsRollup.projectId);

  /**
   * A project whose newest rollup lags the newest project's by more than the
   * silence lookback is dead, not late: past that point silence no longer
   * judges it, and its frozen last window would be re-judged and "extended"
   * forever. The old instance-wide anchor dropped such a project by sliding
   * past it; this keeps that. Measured against data, not the clock, so a
   * single-project database with pinned old traffic is judged as before.
   */
  const newestMs = Math.max(...anchors.map((a) => a.latest?.getTime() ?? Number.NEGATIVE_INFINITY));
  const staleBeforeMs = newestMs - config.silence.maxLookbackMinutes * MINUTE_MS;

  // With no rollups at all there is no project to judge; the top-level window
  // falls back to the clock, as it always did, so the CLI has a line to print.
  const fallbackEndMs = floorToMinute(options.now?.getTime() ?? Date.now());
  let topWindowEndMs: number | null = null;

  const results: ServiceDetectionResult[] = [];

  for (const { projectId, latest } of anchors) {
    if (!latest || latest.getTime() < staleBeforeMs) continue;
    if (scopeId !== undefined && projectId !== scopeId) continue;
    const windowEndMs = latest.getTime() + MINUTE_MS;
    if (topWindowEndMs === null || windowEndMs > topWindowEndMs) topWindowEndMs = windowEndMs;

    const windowEnd = new Date(windowEndMs);
    const windowStart = new Date(windowEndMs - config.windowMinutes * MINUTE_MS);
    const baselineEnd = new Date(windowStart.getTime() - config.baselineGapMinutes * MINUTE_MS);
    const baselineStart = new Date(baselineEnd.getTime() - config.baselineMinutes * MINUTE_MS);

    const serviceRows = await db
      .selectDistinct({ service: metricsRollup.service })
      .from(metricsRollup)
      .where(and(eq(metricsRollup.projectId, projectId), gte(metricsRollup.bucketStart, baselineStart)));

    for (const { service } of serviceRows) {
      const base = { projectId, service, windowStart, windowEnd };

      if (silentServices.has(serviceKey(projectId, service))) {
        results.push({
          ...base,
          triggers: [],
          action: "none",
          anomalyId: null,
          addedKinds: [],
          skippedReason: "silent — judged by service_silent, not by a stale window",
        });
        continue;
      }

      const baseline = await loadBaselineStats(projectId, service, baselineStart, baselineEnd);

      if (baseline.minutes < config.minBaselineMinutes) {
        results.push({
          ...base,
          triggers: [],
          action: "none",
          anomalyId: null,
          addedKinds: [],
          skippedReason: `only ${baseline.minutes} min of baseline (need ${config.minBaselineMinutes})`,
        });
        continue;
      }

      const window = await loadWindowStats(projectId, service, windowStart, windowEnd);
      const triggers = runDetectors(window, baseline, config);

      if (triggers.length === 0) {
        results.push({ ...base, triggers: [], action: "none", anomalyId: null, addedKinds: [] });
        continue;
      }

      const { action, anomalyId, addedKinds } = await persistAnomaly(
        projectId,
        service,
        windowStart,
        windowEnd,
        triggers,
        config,
      );

      results.push({ ...base, triggers, action, anomalyId, addedKinds });
    }
  }

  const topEndMs = topWindowEndMs ?? fallbackEndMs;
  return {
    windowStart: new Date(topEndMs - config.windowMinutes * MINUTE_MS),
    windowEnd: new Date(topEndMs),
    services: results,
    silent,
  };
}

/**
 * The silence pass — the one place detection reads the wall clock.
 *
 * Everything above anchors to the newest rollup, so that detection and the
 * rollup worker agree about "now". That is exactly what makes silence
 * invisible to it: a dead service writes no newest rollup, so its window
 * freezes on the last healthy minute and reports clean forever. This pass asks
 * the opposite question — how long since each service was last heard from —
 * and hands plain values to the pure `detectSilence`.
 *
 * It reads the raw log table rather than rollups, for the same reason
 * classification does: the rollup worker can lag, and a stale rollup would
 * read as a silent service.
 *
 * A silence anomaly goes through the same merge rule as any other, so a
 * service that threw errors and then died extends the incident already open
 * for it rather than opening a second one, and a sustained outage is one row
 * however many times the loop runs.
 */
async function runSilenceDetection(
  now: Date,
  config: DetectionConfig,
  scopeId?: number,
): Promise<ServiceDetectionResult[]> {
  const lookbackStart = new Date(now.getTime() - config.silence.maxLookbackMinutes * MINUTE_MS);

  // Grouped by (project, service): every project, unless the run is scoped to one.
  const lastSeenRows = await db
    .select({ projectId: logs.projectId, service: logs.service, lastSeenAt: max(logs.timestamp) })
    .from(logs)
    .where(
      and(
        gte(logs.timestamp, lookbackStart),
        scopeId === undefined ? undefined : eq(logs.projectId, scopeId),
      ),
    )
    .groupBy(logs.projectId, logs.service);

  const results: ServiceDetectionResult[] = [];

  for (const { projectId, service, lastSeenAt } of lastSeenRows) {
    if (!lastSeenAt) continue;

    const baselineStart = new Date(
      lastSeenAt.getTime() - config.silence.baselineMinutes * MINUTE_MS,
    );
    const [baseline] = await db
      .select({ n: count() })
      .from(logs)
      .where(
        and(
          eq(logs.projectId, projectId),
          eq(logs.service, service),
          gte(logs.timestamp, baselineStart),
          lte(logs.timestamp, lastSeenAt),
        ),
      );

    const trigger = detectSilence(
      {
        service,
        lastSeenAt,
        baselineLinesPerMinute: (baseline?.n ?? 0) / config.silence.baselineMinutes,
      },
      now,
      config,
    );

    if (!trigger) continue;

    // The window is the silence itself: from the last line to now.
    const windowStart = new Date(floorToMinute(lastSeenAt.getTime()));
    const windowEnd = new Date(floorToMinute(now.getTime()));
    const { action, anomalyId, addedKinds } = await persistAnomaly(
      projectId,
      service,
      windowStart,
      windowEnd,
      [trigger],
      config,
    );

    results.push({ projectId, service, windowStart, windowEnd, triggers: [trigger], action, anomalyId, addedKinds });
  }

  return results;
}
