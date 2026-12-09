/**
 * The entire data model — all six tables, in one file.
 *
 * WHAT THIS FILE DOES
 * Defines every table with Drizzle, along with its indexes and the TypeScript
 * types inferred from them. Nothing else in the codebase declares storage; if a
 * column exists, it is here.
 *
 * THE SIX TABLES AND HOW THEY RELATE
 *
 *   logs             Raw entries, one row per log line. The only table written
 *                    in the hot path. Indexed on (service, timestamp) because
 *                    every detection query is time-windowed, and on
 *                    (service, error_signature) so new-signature lookup is an
 *                    index hit rather than a scan.
 *
 *   metrics_rollup   Per-minute aggregates computed from logs by the rollup
 *                    worker. Detection reads these — sixty rows — instead of
 *                    hundreds of thousands of raw ones. The UNIQUE index on
 *                    (service, endpoint, bucket_start) is what makes the worker
 *                    idempotent: re-running it upserts rather than duplicates.
 *                    `endpoint = ""` is the sentinel for the service-wide row.
 *
 *   anomalies        Tier 1 writes window + triggers and leaves severity,
 *                    summary and is_real_incident NULL. Tier 2 fills them.
 *                    Those NULLs are the handoff contract between the tiers —
 *                    "unclassified" is `severity IS NULL`, not a status value,
 *                    so an anomaly is never classified twice however its status
 *                    later moves.
 *
 *   correlations     Phase 3. Suspected commit, confidence, reasoning.
 *   hypotheses       Phase 4. Root cause and suggested fix. `applied` defaults
 *                    to false and stays there — the agent diagnoses, a human
 *                    decides. That gate is deliberate.
 *   llm_calls        One row per model invocation: tokens, latency, repair
 *                    attempts, success. Failures included, because a call that
 *                    burned tokens and produced nothing still cost quota. This
 *                    table is what substantiates the two-tier cost claim.
 *
 * WHY SQLITE LOOKS LIKE POSTGRES HERE
 * Timestamps are stored as epoch milliseconds and JSON as text — SQLite's
 * equivalents of `timestamptz` and `jsonb`. The types are declared through
 * Drizzle's mode options (`{ mode: "timestamp_ms" }`, `{ mode: "json" }`), so
 * application code already works in `Date` and typed objects.
 *
 * Migrating to Postgres is therefore a change to the column builders in THIS
 * FILE and the driver in `client.ts`. No query and no application code changes.
 */

import { randomUUID } from "node:crypto";
import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type {
  AnomalyStatus,
  AnomalyTrigger,
  LogLevel,
  LogMetadata,
  Severity,
} from "@obs/shared";

const id = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => randomUUID());

/**
 * The project a row belongs to (migration 5). Deliberately NO default here,
 * although the column has one in SQL: an insert that forgets its project must
 * fail to compile rather than land in project 1. See @obs/shared scope.ts.
 */
const projectId = () => integer("project_id").notNull();

const createdAt = () =>
  integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date());

export const logs = sqliteTable(
  "logs",
  {
    id: id(),
    projectId: projectId(),
    timestamp: integer("timestamp", { mode: "timestamp_ms" }).notNull(),
    service: text("service").notNull(),
    level: text("level").$type<LogLevel>().notNull(),
    message: text("message").notNull(),
    /**
     * Normalised error signature, computed once at ingest for error-level
     * entries only. Strictly this is a hair more than "validate and persist",
     * but it is a pure O(1) string transform, and precomputing it turns the
     * new-error-signature detector into an indexed lookup instead of a regex
     * pass over millions of rows at query time.
     */
    errorSignature: text("error_signature"),
    metadata: text("metadata", { mode: "json" }).$type<LogMetadata>().notNull(),
  },
  (t) => [
    // Every detection query is time-windowed per service.
    index("logs_project_service_ts_idx").on(t.projectId, t.service, t.timestamp),
    index("logs_project_signature_idx").on(t.projectId, t.service, t.errorSignature),
  ],
);

/**
 * Per-minute aggregates computed from raw logs by a background worker.
 * Detection reads these cheap rollups, never the raw log table.
 */
export const metricsRollup = sqliteTable(
  "metrics_rollup",
  {
    id: id(),
    projectId: projectId(),
    bucketStart: integer("bucket_start", { mode: "timestamp_ms" }).notNull(),
    service: text("service").notNull(),
    endpoint: text("endpoint").notNull().default(""),
    requestCount: integer("request_count").notNull().default(0),
    errorCount: integer("error_count").notNull().default(0),
    p50Ms: integer("p50_ms").notNull().default(0),
    p95Ms: integer("p95_ms").notNull().default(0),
    p99Ms: integer("p99_ms").notNull().default(0),
  },
  (t) => [
    // One row per service/endpoint/minute — makes the worker idempotent.
    uniqueIndex("metrics_rollup_project_bucket_idx").on(t.projectId, t.service, t.endpoint, t.bucketStart),
  ],
);

export const anomalies = sqliteTable(
  "anomalies",
  {
    id: id(),
    projectId: projectId(),
    /**
     * When Tier 1 LAST fired on this anomaly, not when it first did: the
     * engine refreshes it on every merge, which is what keeps an ongoing
     * incident inside alerting's lookback. `windowStart` is when it began.
     */
    detectedAt: integer("detected_at", { mode: "timestamp_ms" }).notNull(),
    windowStart: integer("window_start", { mode: "timestamp_ms" }).notNull(),
    windowEnd: integer("window_end", { mode: "timestamp_ms" }).notNull(),
    service: text("service").notNull(),
    /** Which Tier 1 statistical signal(s) fired. */
    triggers: text("triggers", { mode: "json" }).$type<AnomalyTrigger[]>().notNull(),

    // --- Populated by Tier 2 (LLM classifier); null until then. ---
    severity: text("severity").$type<Severity>(),
    summary: text("summary"),
    isRealIncident: integer("is_real_incident", { mode: "boolean" }),
    /**
     * The endpoint, dependency or subsystem Tier 2 implicated, or "unknown"
     * when the evidence identified none.
     *
     * Added in Phase 3. The classifier had produced this field since Phase 2 —
     * the CLI printed it and the eval scored it — but nothing wrote it down,
     * so it existed only for the length of one process. Correlation is the
     * first consumer that needs it later than the call that produced it.
     */
    affectedArea: text("affected_area"),
    /**
     * Set by Tier 2 BEFORE the model is called: whether the evidence packet
     * contains text addressed to the model (classification/injection.ts), and
     * the first such line. Null until a packet has been scanned. A flagged
     * anomaly pages on the "injection" reason whatever the model concludes —
     * including when the call fails, which is why it is written first.
     */
    injectionSuspected: integer("injection_suspected", { mode: "boolean" }),
    injectionEvidence: text("injection_evidence"),

    status: text("status").$type<AnomalyStatus>().notNull().default("open"),
    createdAt: createdAt(),
  },
  (t) => [index("anomalies_project_window_idx").on(t.projectId, t.service, t.windowStart)],
);

export const correlations = sqliteTable(
  "correlations",
  {
    id: id(),
    projectId: projectId(),
    anomalyId: text("anomaly_id")
      .notNull()
      .references(() => anomalies.id, { onDelete: "cascade" }),
    /** Null when no candidate commit plausibly explains the anomaly. */
    suspectedCommitSha: text("suspected_commit_sha"),
    confidence: real("confidence").notNull(),
    reasoning: text("reasoning").notNull(),
    implicatedFiles: text("implicated_files", { mode: "json" })
      .$type<string[]>()
      .notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("correlations_anomaly_idx").on(t.anomalyId)],
);

export const hypotheses = sqliteTable(
  "hypotheses",
  {
    id: id(),
    projectId: projectId(),
    anomalyId: text("anomaly_id")
      .notNull()
      .references(() => anomalies.id, { onDelete: "cascade" }),
    /**
     * Whether the diff explains the failure at all. False is a real answer and
     * a useful one — it means this stage disagrees with the correlation it was
     * handed, which is worth seeing rather than reconciling away.
     */
    explainsTheFailure: integer("explains_the_failure", { mode: "boolean" })
      .notNull()
      .default(true),
    rootCause: text("root_cause").notNull(),
    suggestedFix: text("suggested_fix").notNull(),
    confidence: real("confidence").notNull(),
    /**
     * Stays false. The agent diagnoses; a human decides whether to act.
     * Any write action is gated behind explicit human confirmation.
     */
    applied: integer("applied", { mode: "boolean" }).notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index("hypotheses_anomaly_idx").on(t.anomalyId)],
);

/**
 * One row per LLM invocation. This table is how we substantiate the central
 * claim of the two-tier design — that the model fires rarely and cheaply.
 */
export const llmCalls = sqliteTable(
  "llm_calls",
  {
    id: id(),
    projectId: projectId(),
    anomalyId: text("anomaly_id").references(() => anomalies.id, {
      onDelete: "cascade",
    }),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    agent: text("agent").notNull(),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    latencyMs: integer("latency_ms").notNull(),
    repairAttempts: integer("repair_attempts").notNull().default(0),
    succeeded: integer("succeeded", { mode: "boolean" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("llm_calls_anomaly_idx").on(t.anomalyId),
    index("llm_calls_project_time_idx").on(t.projectId, t.createdAt),
  ],
);

/**
 * One row per alert ATTEMPT, per channel.
 *
 * This is what makes alerting idempotent: a successful row for
 * (anomaly, reason, channel) means that alert is never sent again, however
 * many times the watch loop runs. Failures are rows too — a webhook that is
 * down is retried on the next tick, up to a cap, and the cap is counted from
 * here rather than held in memory, so a restart does not reset it.
 */
export const alerts = sqliteTable(
  "alerts",
  {
    id: id(),
    projectId: projectId(),
    anomalyId: text("anomaly_id")
      .notNull()
      .references(() => anomalies.id, { onDelete: "cascade" }),
    /** `incident` (Tier 2 judged it real) or `silence` (Tier 1 alone). */
    reason: text("reason").notNull(),
    /** `slack`, `webhook` or `console`. */
    channel: text("channel").notNull(),
    succeeded: integer("succeeded", { mode: "boolean" }).notNull(),
    error: text("error"),
    createdAt: createdAt(),
  },
  (t) => [index("alerts_anomaly_idx").on(t.anomalyId)],
);

/**
 * One row: the highest `logs` rowid the rollup has accounted for. Ingest
 * order, not event time, is what tells the rollup a minute needs recomputing
 * — see detection/rollup-plan.ts for the failure that made it necessary.
 */
export const rollupState = sqliteTable("rollup_state", {
  id: integer("id").primaryKey(),
  lastLogRowid: integer("last_log_rowid").notNull(),
});

/**
 * What shipped, and when: one row per (service, sha, environment), sent by CI
 * through `POST /deploys`. Stored and visible, but deliberately NOT part of the
 * correlation packet yet: that packet is embedded in every golden case, so
 * adding to it invalidates all of them. Kept forever, like verdicts.
 */
export const deploys = sqliteTable(
  "deploys",
  {
    id: id(),
    projectId: projectId(),
    service: text("service").notNull(),
    sha: text("sha").notNull(),
    environment: text("environment").notNull(),
    deployedAt: integer("deployed_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("deploys_project_identity_idx").on(t.projectId, t.service, t.sha, t.environment),
    index("deploys_project_time_idx").on(t.projectId, t.service, t.deployedAt),
  ],
);

export type LogRow = typeof logs.$inferSelect;
export type NewLogRow = typeof logs.$inferInsert;
export type AnomalyRow = typeof anomalies.$inferSelect;
export type MetricsRollupRow = typeof metricsRollup.$inferSelect;
