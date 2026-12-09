/**
 * Phase 4 orchestration — loading the incident and its commit, calling the
 * model, persisting the hypothesis.
 *
 * WHAT THIS FILE DOES
 * For each attributed incident with no hypothesis: fetches the blamed commit
 * WITH its diff, renders the packet, sends it through `generateStructured`, and
 * writes a `hypotheses` row. The impure counterpart to the pure `context.ts`.
 *
 * WHAT "PENDING" MEANS, AND THE ONE STAGE THAT NARROWS TWICE
 * A real incident, with a correlation that named a commit, and no hypothesis
 * row. The funnel by this point has narrowed four times:
 *
 *   every window            → what Tier 1 flagged
 *   what Tier 1 flagged     → what Tier 2 called real
 *   what Tier 2 called real → what Phase 3 correlated
 *   what Phase 3 correlated → what it ATTRIBUTED to a commit
 *
 * That last narrowing is this stage's own, and it is a real scoping decision
 * rather than an implementation gap. A correlation that declined has no commit,
 * therefore no diff, therefore nothing to explain a fix against — and "diagnose
 * this from logs alone" is a weaker task that Tier 2's summary already half
 * performs. Incidents with no attributable commit get no hypothesis, and that
 * limitation is stated rather than papered over.
 *
 * WHY THE COMMIT IS RE-FETCHED RATHER THAN STORED
 * `correlations` stores a sha, not a diff. Re-reading the patch from git at
 * diagnosis time means the packet always reflects what the repository actually
 * contains, and a sha that has since been rewritten or garbage-collected fails
 * loudly here instead of producing a confident explanation of a commit that no
 * longer exists.
 *
 * WHY IT FETCHES BY SHA AND NOT BY LOOKBACK
 * `collectCommits` bounds by time, and the commit Phase 3 blamed is guaranteed
 * to be inside that window — but only for the lookback Phase 3 used. Asking git
 * for one sha directly removes the coupling entirely.
 *
 * THE HUMAN GATE
 * `applied` defaults to false and is never written by this file. There is no
 * code path in this repository that applies a suggested fix. That is deliberate
 * and is the whole reason the column exists.
 *
 * PROJECTS
 * An anomaly, its correlation and its hypothesis all belong to one project.
 * The correlation is joined on the anomaly's id AND project, the hypothesis is
 * written to that project, and `options.scope` narrows a run to one project
 * (default: every project; self-hosted that is project 1). The project never
 * enters the packet, so golden cases stay byte-identical.
 */

import { and, asc, desc, eq, notInArray, sql } from "drizzle-orm";
import {
  hypothesisSchema,
  type CandidateCommit,
  type ProjectScope,
  type Hypothesis,
  type LlmCallStats,
  type Severity,
} from "@obs/shared";
import { db } from "../db/client";
import { anomalies, correlations, hypotheses } from "../db/schema";
import { recordLlmCall } from "../llm/calls";
import { createProvider } from "../llm";
import { generateStructured } from "../llm/structured";
import type { LlmProvider } from "../llm/types";
import { commitBySha } from "../correlation/git";
import { renderDiagnosisContext, type DiagnosisInput } from "./context";
import { ROOT_CAUSE_SYSTEM_PROMPT } from "./prompt";

export type DiagnosisStatus = "diagnosed" | "failed";

export interface DiagnosisOutcome {
  anomalyId: string;
  service: string;
  status: DiagnosisStatus;
  sha?: string;
  hypothesis?: Hypothesis;
  stats?: LlmCallStats;
  error?: string;
}

export interface DiagnosisRunResult {
  provider: string;
  model: string;
  outcomes: DiagnosisOutcome[];
}

export interface DiagnoseOptions {
  provider?: LlmProvider | undefined;
  /** Cap per run, so a backlog cannot empty a free-tier quota in one go. */
  limit?: number | undefined;
  anomalyId?: string | undefined;
  /**
   * Anomalies to pass over this run. `pnpm watch` uses it to back off one that
   * keeps failing, so it cannot hold up every row queued behind it.
   */
  excludeIds?: readonly string[] | undefined;
  repoPath?: string | undefined;
  /** Only this project's incidents. Omitted, every project's (the operator's view). */
  scope?: ProjectScope | undefined;
}

interface PendingDiagnosis {
  id: string;
  projectId: number;
  service: string;
  windowStart: Date;
  windowEnd: Date;
  triggers: DiagnosisInput["triggers"];
  severity: Severity | null;
  summary: string | null;
  affectedArea: string | null;
  sha: string | null;
  reasoning: string;
  confidence: number;
  implicatedFiles: string[];
}

const PENDING_COLUMNS = {
  id: anomalies.id,
  projectId: anomalies.projectId,
  service: anomalies.service,
  windowStart: anomalies.windowStart,
  windowEnd: anomalies.windowEnd,
  triggers: anomalies.triggers,
  severity: anomalies.severity,
  summary: anomalies.summary,
  affectedArea: anomalies.affectedArea,
  sha: correlations.suspectedCommitSha,
  reasoning: correlations.reasoning,
  confidence: correlations.confidence,
  implicatedFiles: correlations.implicatedFiles,
};

/**
 * The anomaly ⋈ correlation join used by every read here. The correlation must
 * be in the anomaly's own project, not merely carry its id.
 */
function incidentsWithCorrelation() {
  return db
    .select(PENDING_COLUMNS)
    .from(anomalies)
    .innerJoin(
      correlations,
      and(eq(correlations.anomalyId, anomalies.id), eq(correlations.projectId, anomalies.projectId)),
    );
}

/** The anomaly filter for a scope; no scope means every project. */
function inScope(scope: ProjectScope | undefined) {
  return scope ? eq(anomalies.projectId, scope.projectId) : undefined;
}

/**
 * Attributed incidents with no hypothesis yet, oldest first.
 *
 * Keyed off the absence of a row rather than a status value, for the same
 * reason Tier 2 keys off `severity IS NULL` and Phase 3 off the absence of a
 * correlation: a status a later phase moves would otherwise cause silent
 * re-work.
 */
async function loadPending(options: DiagnoseOptions): Promise<PendingDiagnosis[]> {
  // Correlated subquery: a hypothesis counts only in its anomaly's own project.
  const alreadyDiagnosed = db
    .select({ id: hypotheses.anomalyId })
    .from(hypotheses)
    .where(eq(hypotheses.projectId, anomalies.projectId));

  const base = incidentsWithCorrelation();

  if (options.anomalyId) {
    return base.where(and(eq(anomalies.id, options.anomalyId), inScope(options.scope))) as Promise<
      PendingDiagnosis[]
    >;
  }

  return base
    .where(
      and(
        eq(anomalies.isRealIncident, true),
        inScope(options.scope),
        // A declined correlation has no commit, so there is no diff to reason
        // from. See the header on why that is a scoping decision.
        sql`${correlations.suspectedCommitSha} is not null`,
        notInArray(anomalies.id, alreadyDiagnosed),
        options.excludeIds?.length ? notInArray(anomalies.id, [...options.excludeIds]) : undefined,
      ),
    )
    .orderBy(asc(anomalies.detectedAt))
    .limit(options.limit ?? 10) as Promise<PendingDiagnosis[]>;
}

export async function buildDiagnosisInput(
  pending: PendingDiagnosis,
  commit: CandidateCommit,
): Promise<DiagnosisInput> {
  if (pending.severity === null || pending.summary === null) {
    throw new Error(
      `anomaly ${pending.id} has not been classified — run \`pnpm classify\` first`,
    );
  }

  return {
    service: pending.service,
    windowStart: pending.windowStart,
    windowEnd: pending.windowEnd,
    triggers: pending.triggers,
    severity: pending.severity,
    summary: pending.summary,
    affectedArea: pending.affectedArea ?? "unknown",
    commit,
    correlationReasoning: pending.reasoning,
    correlationConfidence: pending.confidence,
    implicatedFiles: pending.implicatedFiles,
  };
}

/**
 * Persist the hypothesis. `applied` is left at its default of false and is
 * never set by this code — the agent diagnoses, a human decides.
 */
async function persistHypothesis(
  incident: Pick<PendingDiagnosis, "id" | "projectId">,
  hypothesis: Hypothesis,
): Promise<void> {
  const anomalyId = incident.id;
  await db.insert(hypotheses).values({
    projectId: incident.projectId,
    anomalyId,
    explainsTheFailure: hypothesis.explainsTheFailure,
    rootCause: hypothesis.rootCause,
    suggestedFix: hypothesis.suggestedFix,
    confidence: hypothesis.confidence,
  });

  await db
    .update(anomalies)
    .set({ status: "diagnosed" })
    .where(and(eq(anomalies.id, anomalyId), eq(anomalies.projectId, incident.projectId)));
}

export async function diagnoseAnomalies(
  options: DiagnoseOptions = {},
): Promise<DiagnosisRunResult> {
  const provider = options.provider ?? createProvider();
  const pending = await loadPending(options);
  const outcomes: DiagnosisOutcome[] = [];

  for (const incident of pending) {
    try {
      if (incident.sha === null) {
        throw new Error(
          "the correlation for this anomaly named no commit, so there is no diff to diagnose",
        );
      }

      const commit = await commitBySha(incident.sha, options.repoPath);
      if (!commit) {
        throw new Error(
          `commit ${incident.sha.slice(0, 10)} is not in the target repository any more`,
        );
      }

      const input = await buildDiagnosisInput(incident, commit);

      const { value, stats } = await generateStructured({
        provider,
        schema: hypothesisSchema,
        system: ROOT_CAUSE_SYSTEM_PROMPT,
        user: renderDiagnosisContext(input),
        agent: "root_cause",
        anomalyId: incident.id,
        onCall: recordLlmCall,
      });

      await persistHypothesis(incident, value);

      outcomes.push({
        anomalyId: incident.id,
        service: incident.service,
        status: "diagnosed",
        sha: incident.sha,
        hypothesis: value,
        stats,
      });
    } catch (error) {
      outcomes.push({
        anomalyId: incident.id,
        service: incident.service,
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return { provider: provider.name, model: provider.model, outcomes };
}

/**
 * How many correlations actually named a commit.
 *
 * This stage only runs on those, so "nothing to diagnose" most often means the
 * correlator declined — which is a finding, not a backlog. Reporting it as
 * "already diagnosed" would hide the most interesting state this pipeline
 * produces.
 */
export async function attributedCount(scope?: ProjectScope): Promise<number> {
  // instance-wide unless scoped: the operator's CLI counts every project.
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(correlations)
    .where(and(sql`${correlations.suspectedCommitSha} is not null`, correlationsInScope(scope)));
  return row?.n ?? 0;
}

function correlationsInScope(scope: ProjectScope | undefined) {
  return scope ? eq(correlations.projectId, scope.projectId) : undefined;
}

export interface DiagnosisFunnel {
  attributed: number;
  diagnosed: number;
  /** Hypotheses whose author judged the diff sufficient. */
  explained: number;
  /** Hypotheses that disagreed with the correlation they were handed. */
  unexplained: number;
  applied: number;
}

/**
 * `unexplained` is reported separately because it is the interesting number: a
 * stage that never disagrees with its input is a stage that is not adding a
 * judgement, and this is the only place that would be visible.
 */
export async function diagnosisFunnel(scope?: ProjectScope): Promise<DiagnosisFunnel> {
  // instance-wide unless scoped: the operator's CLI reports every project.
  const [attributed] = await db
    .select({
      attributed: sql<number>`sum(case when ${correlations.suspectedCommitSha} is not null then 1 else 0 end)`,
    })
    .from(correlations)
    .where(correlationsInScope(scope));

  const [rows] = await db
    .select({
      diagnosed: sql<number>`count(*)`,
      explained: sql<number>`sum(case when ${hypotheses.explainsTheFailure} = 1 then 1 else 0 end)`,
      unexplained: sql<number>`sum(case when ${hypotheses.explainsTheFailure} = 0 then 1 else 0 end)`,
      applied: sql<number>`sum(case when ${hypotheses.applied} = 1 then 1 else 0 end)`,
    })
    .from(hypotheses)
    .where(scope ? eq(hypotheses.projectId, scope.projectId) : undefined);

  return {
    attributed: attributed?.attributed ?? 0,
    diagnosed: rows?.diagnosed ?? 0,
    explained: rows?.explained ?? 0,
    unexplained: rows?.unexplained ?? 0,
    applied: rows?.applied ?? 0,
  };
}

export interface RenderedDiagnosis {
  anomalyId: string;
  sha: string;
  commitFiles: string[];
  context: string;
}

/**
 * Render the packet for an incident, optionally attributing it to a commit
 * OTHER than the one correlation named.
 *
 * The override exists for golden-case capture. A diagnosis case is only hard if
 * the set contains pairs — one incident attributed once to the commit that
 * caused it and once to a commit that plainly could not have — because that is
 * what separates a model reading the diff from one agreeing with whatever it
 * was handed. Building the second half requires attributing an incident to an
 * innocent commit on purpose.
 *
 * The pipeline never passes it: a real diagnosis must reason about the commit
 * Phase 3 actually named.
 *
 * `scope` (or `options.scope`) limits the lookup to one project: an anomaly
 * outside it is treated as not found.
 */
export async function renderDiagnosisFor(
  anomalyId?: string,
  options: DiagnoseOptions = {},
  shaOverride?: string,
  scope: ProjectScope | undefined = options.scope,
): Promise<RenderedDiagnosis | null> {
  const [incident] = anomalyId
    ? ((await incidentsWithCorrelation().where(
        and(eq(anomalies.id, anomalyId), inScope(scope)),
      )) as PendingDiagnosis[])
    : ((await incidentsWithCorrelation()
        .where(inScope(scope))
        .orderBy(desc(anomalies.detectedAt))
        .limit(1)) as PendingDiagnosis[]);

  if (!incident) return null;

  const sha = shaOverride ?? incident.sha;
  if (sha === null) return null;

  const commit = await commitBySha(sha, options.repoPath);
  if (!commit) return null;

  const input = await buildDiagnosisInput(incident, commit);

  return {
    anomalyId: incident.id,
    sha: commit.sha,
    commitFiles: commit.files.map((file) => file.path),
    context: renderDiagnosisContext(input),
  };
}

/** Render the full prompt for an incident without calling anything. */
export async function previewDiagnosisPrompt(
  anomalyId?: string,
  options: DiagnoseOptions = {},
): Promise<string | null> {
  const scope = options.scope;
  const [incident] = anomalyId
    ? ((await incidentsWithCorrelation().where(
        and(eq(anomalies.id, anomalyId), inScope(scope)),
      )) as PendingDiagnosis[])
    : ((await incidentsWithCorrelation()
        .where(and(sql`${correlations.suspectedCommitSha} is not null`, inScope(scope)))
        .orderBy(desc(anomalies.detectedAt))
        .limit(1)) as PendingDiagnosis[]);

  if (!incident || incident.sha === null) return null;

  const commit = await commitBySha(incident.sha, options.repoPath);
  if (!commit) return null;

  const input = await buildDiagnosisInput(incident, commit);
  return `${ROOT_CAUSE_SYSTEM_PROMPT}\n\n---\n\n${renderDiagnosisContext(input)}`;
}
