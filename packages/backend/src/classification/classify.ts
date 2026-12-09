/**
 * Tier 2 orchestration — loading evidence, calling the model, persisting the
 * verdict.
 *
 * WHAT THIS FILE DOES
 * For each unclassified anomaly: assembles the evidence packet from the
 * database, renders it, sends it through `generateStructured`, and writes back
 * severity, summary and is_real_incident. It is the impure counterpart to the
 * pure `context.ts`.
 *
 * WHY IT IS A SEPARATE PASS FROM DETECTION
 * Tier 2 runs as its own command rather than inside the detection engine. That
 * keeps detection runnable with no key, no network and no cost — which is the
 * property that lets "the statistical layer works on its own" stay true rather
 * than becoming a claim nobody can check.
 *
 * WHAT "UNCLASSIFIED" MEANS, AND WHY IT IS NOT A STATUS
 * `severity IS NULL`. Status tracks the incident's lifecycle and later phases
 * will move it; the NULL columns are the ones Tier 1 declared it does not own.
 * Keying off them means an anomaly is never classified twice however its status
 * later changes — which is what makes `pnpm classify` safe to run on a loop.
 *
 * WHERE THE EVIDENCE COMES FROM
 * `evidence.ts` loads and renders the packet (its five queries, the counts
 * from raw logs, the row scan caps). It takes the database handle as a
 * parameter so the dashboard can rebuild the same packet on its own read-only
 * connection; this file passes its own writable `db`.
 *
 * PROJECTS
 * Every anomaly belongs to one project, and its evidence is read from that
 * project only (evidence.ts). The pending queue spans all projects unless
 * `projectId` is given; each row's own `projectId` scopes everything done to
 * it, including the writes below.
 *
 * A FIELD THAT WAS BEING THROWN AWAY
 * `affectedArea` is persisted as of Phase 3. The classifier had produced it
 * since this tier was built — the CLI printed it, the eval scored it — but
 * nothing wrote it to the row, so it lived only as long as the process that
 * generated it. Correlation is the first consumer that needs it later than the
 * call that produced it, which is how the gap surfaced.
 *
 * THE STATUS TRANSITION THIS FILE OWNS
 * A benign verdict sets status to `dismissed`. That is the entire point of the
 * tier — statistics flagged it, reading it said otherwise — and without it the
 * correlation agent would go looking for the commit that caused a deploy
 * restart.
 *
 * FAILURE HANDLING
 * One anomaly failing does not stop the run; the row keeps its NULL severity
 * and is picked up next time. That is right for the most likely cause — a
 * free-tier quota that resets in an hour. `limit` defaults to 10 so a backlog
 * cannot drain a day's quota in a single run.
 */

import { and, asc, desc, eq, isNull, notInArray, sql } from "drizzle-orm";
import {
  classificationSchema,
  projectScope,
  type Classification,
  type LlmCallStats,
  type ProjectScope,
} from "@obs/shared";
import { db } from "../db/client";
import { anomalies } from "../db/schema";
import { recordLlmCall } from "../llm/calls";
import { createProvider } from "../llm";
import { generateStructured } from "../llm/structured";
import type { LlmProvider } from "../llm/types";
import { renderClassificationContext } from "./context";
import {
  buildClassificationInput as buildEvidence,
  evidenceColumns,
  renderContextForAnomaly as renderEvidence,
  type EvidenceAnomaly,
  type RenderedContext,
} from "./evidence";
import { scanForInjection, summariseFindings } from "./injection";
import { CLASSIFIER_SYSTEM_PROMPT } from "./prompt";

export type ClassificationStatus = "classified" | "failed";

export interface ClassificationOutcome {
  anomalyId: string;
  service: string;
  status: ClassificationStatus;
  classification?: Classification;
  stats?: LlmCallStats;
  error?: string;
}

export interface ClassificationRunResult {
  provider: string;
  model: string;
  outcomes: ClassificationOutcome[];
}

export interface ClassifyOptions {
  provider?: LlmProvider | undefined;
  /** Cap per run, so a backlog cannot empty a free-tier quota in one go. */
  limit?: number | undefined;
  /** Classify one specific anomaly, even if already classified. */
  anomalyId?: string | undefined;
  /**
   * Anomalies to pass over this run. `pnpm watch` uses it to back off one that
   * keeps failing, so it cannot hold up every row queued behind it.
   */
  excludeIds?: readonly string[] | undefined;
  /**
   * Only this project's anomalies. Omitted, the queue spans every project
   * (self-host has one; the hosted worker passes its project each turn).
   */
  projectId?: number | undefined;
}

export type { RenderedContext };

/**
 * At least one trigger that is not `service_silent`.
 *
 * An anomaly whose only signal is silence has nothing in it to read — no log
 * lines in the window, by definition — so a model call would spend quota to
 * restate the detector. Those rows stay unclassified, which is honest: no
 * model judged them. Alerting handles them directly from Tier 1 instead.
 *
 * Done in SQL rather than after the query so that a run of silent rows cannot
 * fill the per-run limit and starve the anomalies that do need reading.
 */
const hasReadableTrigger = sql`exists (
  select 1 from json_each(${anomalies.triggers})
  where json_extract(json_each.value, '$.kind') != 'service_silent'
)`;

async function loadPending(options: ClassifyOptions): Promise<EvidenceAnomaly[]> {
  const inProject =
    options.projectId === undefined ? undefined : eq(anomalies.projectId, options.projectId);

  if (options.anomalyId) {
    return db
      .select(evidenceColumns)
      .from(anomalies)
      .where(and(eq(anomalies.id, options.anomalyId), inProject));
  }

  /**
   * "Unclassified" is `severity IS NULL` rather than a status value. Status
   * tracks the incident's lifecycle; the null columns are the ones Tier 1
   * declares it does not own. Keying off them means an anomaly is never
   * classified twice, however its status later moves.
   */
  return db
    .select(evidenceColumns)
    .from(anomalies)
    .where(
      and(
        isNull(anomalies.severity),
        hasReadableTrigger,
        inProject,
        options.excludeIds?.length ? notInArray(anomalies.id, [...options.excludeIds]) : undefined,
      ),
    )
    .orderBy(asc(anomalies.detectedAt))
    .limit(options.limit ?? 10);
}

/**
 * Persist the verdict.
 *
 * A window the classifier judges benign is dismissed here. That is the whole
 * point of the tier: statistics flagged it, reading it said otherwise, and
 * without this the correlation stage would go looking for the commit that
 * caused a deploy restart.
 */
async function persistClassification(
  anomaly: EvidenceAnomaly,
  classification: Classification,
): Promise<void> {
  await db
    .update(anomalies)
    .set({
      severity: classification.severity,
      summary: classification.summary,
      isRealIncident: classification.isRealIncident,
      affectedArea: classification.affectedArea,
      status: classification.isRealIncident ? "open" : "dismissed",
    })
    .where(and(eq(anomalies.id, anomaly.id), eq(anomalies.projectId, anomaly.projectId)));
}

export async function classifyAnomalies(
  options: ClassifyOptions = {},
): Promise<ClassificationRunResult> {
  const provider = options.provider ?? createProvider();
  const pending = await loadPending(options);
  const outcomes: ClassificationOutcome[] = [];

  for (const anomaly of pending) {
    const input = await buildEvidence(db, anomaly);
    const packet = renderClassificationContext(input);

    /**
     * Scanned and written BEFORE the call. An injection that makes the model
     * fail to answer at all must still page, and a failed call persists
     * nothing else. See classification/injection.ts.
     */
    const findings = scanForInjection(packet);
    await db
      .update(anomalies)
      .set({ injectionSuspected: findings.length > 0, injectionEvidence: summariseFindings(findings) })
      .where(and(eq(anomalies.id, anomaly.id), eq(anomalies.projectId, anomaly.projectId)));

    try {
      const { value, stats } = await generateStructured({
        provider,
        schema: classificationSchema,
        system: CLASSIFIER_SYSTEM_PROMPT,
        user: packet,
        agent: "classifier",
        anomalyId: anomaly.id,
        onCall: recordLlmCall,
      });

      await persistClassification(anomaly, value);

      outcomes.push({
        anomalyId: anomaly.id,
        service: anomaly.service,
        status: "classified",
        classification: value,
        stats,
      });
    } catch (error) {
      /**
       * One anomaly failing does not stop the run. The row keeps its null
       * severity and is picked up next time, which is the right behaviour for
       * the most likely cause: a free-tier quota that resets in an hour.
       */
      outcomes.push({
        anomalyId: anomaly.id,
        service: anomaly.service,
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return { provider: provider.name, model: provider.model, outcomes };
}

/**
 * How many anomalies exist at all — in one project, or (no scope) everywhere.
 *
 * Used only to tell two empty results apart. "Nothing to classify" has two
 * causes — every anomaly already has a verdict, or there are no anomalies —
 * and reporting the first when the second is true sends someone looking for a
 * bug in Tier 2 when what they actually need is `pnpm detect`.
 */
export async function anomalyCount(scope?: ProjectScope): Promise<number> {
  // instance-wide without a scope: the operator CLI's count, across every project.
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(anomalies)
    .where(scope ? eq(anomalies.projectId, scope.projectId) : undefined);
  return row?.n ?? 0;
}

export interface ClassificationFunnel {
  anomalies: number;
  classified: number;
  realIncidents: number;
  dismissed: number;
}

/**
 * The funnel, which is the number the two-tier design is argued from: how many
 * windows Tier 1 raised, and how many of those the LLM was actually asked
 * about. Every anomaly not in `classified` is a model call that never happened.
 */
export async function classificationFunnel(scope?: ProjectScope): Promise<ClassificationFunnel> {
  // instance-wide without a scope: `pnpm classify --stats` reports the whole install.
  const [row] = await db
    .select({
      anomalies: sql<number>`count(*)`,
      classified: sql<number>`sum(case when ${anomalies.severity} is not null then 1 else 0 end)`,
      realIncidents: sql<number>`sum(case when ${anomalies.isRealIncident} = 1 then 1 else 0 end)`,
      dismissed: sql<number>`sum(case when ${anomalies.isRealIncident} = 0 then 1 else 0 end)`,
    })
    .from(anomalies)
    .where(scope ? eq(anomalies.projectId, scope.projectId) : undefined);

  return {
    anomalies: row?.anomalies ?? 0,
    classified: row?.classified ?? 0,
    realIncidents: row?.realIncidents ?? 0,
    dismissed: row?.dismissed ?? 0,
  };
}

/**
 * Build the evidence packet for one anomaly, defaulting to the most recent.
 *
 * The default is what makes capturing a golden case a single command: inject a
 * scenario, detect, capture — with no id to copy between steps.
 *
 * With a scope, only that project's anomalies are found (null otherwise).
 * Without one this is an operator lookup: the anomaly's own project then
 * scopes its evidence. Code serving a user (the dashboard) must pass a scope,
 * or better, call `evidence.ts`'s `renderContextForAnomaly` with its own handle.
 */
export async function renderContextForAnomaly(
  anomalyId?: string,
  scope?: ProjectScope,
): Promise<RenderedContext | null> {
  // instance-wide without a scope: capture and `--preview` name an anomaly by id, or want the newest.
  const [row] = await db
    .select({ id: anomalies.id, projectId: anomalies.projectId })
    .from(anomalies)
    .where(
      and(
        anomalyId === undefined ? undefined : eq(anomalies.id, anomalyId),
        scope ? eq(anomalies.projectId, scope.projectId) : undefined,
      ),
    )
    .orderBy(desc(anomalies.detectedAt))
    .limit(1);

  if (!row) return null;
  return renderEvidence(db, scope ?? projectScope(row.projectId), row.id);
}

/** Render the full prompt for an anomaly without calling anything. */
export async function previewPrompt(
  anomalyId: string,
  scope?: ProjectScope,
): Promise<string | null> {
  const rendered = await renderContextForAnomaly(anomalyId, scope);
  if (!rendered) return null;

  return `${CLASSIFIER_SYSTEM_PROMPT}\n\n---\n\n${rendered.context}`;
}

/**
 * The evidence for one anomaly, on this process's database handle. Kept for
 * callers of the old one-argument form; `evidence.ts` has the handle-taking one.
 */
export function buildClassificationInput(anomaly: EvidenceAnomaly) {
  return buildEvidence(db, anomaly);
}
