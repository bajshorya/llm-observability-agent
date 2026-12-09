/**
 * The two-tenant fixture: two projects, one database, the SAME service names
 * and the same timestamps, so the only thing keeping them apart is project_id.
 *
 *   project 1 ("A")  orders-api 10 req/min, errors "tenant A secret ..." in the
 *                    last 5 minutes; billing stops logging at 09:30 (silent)
 *   project 2 ("B")  orders-api 20 req/min, errors "tenant B secret ..." in the
 *                    same 5 minutes; billing keeps logging to the end
 *
 * The rates differ so a blended rollup is visible as a wrong count, and B's
 * billing is live so a silence check keyed by service alone would miss A's.
 *
 * `seedTwoTenants` runs the real pipeline (ingest, rollup, detection, stub
 * classification, alerts to the console) and then adds the verdict rows a
 * model would have written. It imports every backend module LAZILY: the caller
 * must set DATABASE_URL first, because db/client opens the file on import.
 */

export const SECRET_A = "tenant A secret";
export const SECRET_B = "tenant B secret";
export const SERVICE = "orders-api";
export const SILENT_SERVICE = "billing";

const MINUTE = 60_000;
export const START = new Date("2026-12-01T08:55:00Z");
/** One past the last minute of traffic. */
export const END = new Date("2026-12-01T10:05:00Z");
/** Detection's clock: a minute after the data ends, so live services are live. */
export const NOW = new Date("2026-12-01T10:06:00Z");
const BURST_FROM = END.getTime() - 5 * MINUTE;
const BILLING_A_STOPS = new Date("2026-12-01T09:30:00Z").getTime();

export const RATE = { 1: 10, 2: 20 } as const;

export function secretFor(projectId: 1 | 2): string {
  return projectId === 1 ? SECRET_A : SECRET_B;
}

/** Raw ingest entries for one project, exactly as a client would send them. */
export function twoTenantEntries(projectId: 1 | 2): unknown[] {
  const entries: unknown[] = [];
  const rate = RATE[projectId];
  for (let t = START.getTime(); t < END.getTime(); t += MINUTE) {
    for (let i = 0; i < rate; i += 1) {
      const timestamp = new Date(t + Math.floor((i * MINUTE) / rate)).toISOString();
      const error = t >= BURST_FROM && i % 5 < 2;
      entries.push({
        timestamp,
        service: SERVICE,
        level: error ? "error" : "info",
        message: error ? `${secretFor(projectId)}: card declined for order ${t / MINUTE + i}` : "GET /orders 200",
        metadata: { endpoint: "/orders", method: "GET", statusCode: error ? 500 : 200, latencyMs: 40 + (i % 7) },
      });
    }
    if (projectId === 1 && t >= BILLING_A_STOPS) continue;
    for (let i = 0; i < 10; i += 1) {
      entries.push({
        timestamp: new Date(t + i * 6_000).toISOString(),
        service: SILENT_SERVICE,
        level: "info",
        message: "invoice issued",
        metadata: { endpoint: "/invoices", statusCode: 200, latencyMs: 30 },
      });
    }
  }
  return entries;
}

export async function seedTwoTenants(options: { sha: string }) {
  const { and, eq } = await import("drizzle-orm");
  const { db } = await import("../db/client");
  const { anomalies, correlations, hypotheses } = await import("../db/schema");
  const { storeEntries } = await import("../routes/ingest");
  const { runRollup } = await import("../detection/rollup");
  const { runDetection } = await import("../detection/engine");
  const { classifyAnomalies } = await import("../classification/classify");
  const { createStubProvider } = await import("../llm/providers/stub");
  const { sendPendingAlerts } = await import("../alerting/notify");

  const stored = { 1: await storeEntries(1, twoTenantEntries(1)), 2: await storeEntries(2, twoTenantEntries(2)) };
  const rollup = await runRollup();
  const detection = await runDetection({ now: NOW });

  const idOf = (projectId: number, service: string) => {
    const row = [...detection.services, ...detection.silent].find(
      (r) => r.projectId === projectId && r.service === service && r.anomalyId !== null,
    );
    if (!row?.anomalyId) throw new Error(`fixture: no anomaly for project ${projectId} ${service}`);
    return row.anomalyId;
  };
  const ids = { a: idOf(1, SERVICE), b: idOf(2, SERVICE), silentA: idOf(1, SILENT_SERVICE) };

  // Classify one project at a time, so each run's isolation can be checked.
  const classifiedA = await classifyAnomalies({ provider: createStubProvider(), projectId: 1 });
  const afterA = await db.select({ id: anomalies.id, severity: anomalies.severity }).from(anomalies).where(eq(anomalies.id, ids.b));
  const classifiedB = await classifyAnomalies({ provider: createStubProvider(), projectId: 2 });

  // The verdicts a real model would write, each carrying its tenant's secret.
  for (const [projectId, id] of [[1, ids.a], [2, ids.b]] as const) {
    await db
      .update(anomalies)
      .set({ severity: "critical", isRealIncident: true, summary: `${secretFor(projectId)} summary`, status: "diagnosed" })
      .where(and(eq(anomalies.id, id), eq(anomalies.projectId, projectId)));
    await db.insert(correlations).values({
      projectId,
      anomalyId: id,
      suspectedCommitSha: options.sha,
      confidence: 0.9,
      reasoning: `${secretFor(projectId)} reasoning`,
      implicatedFiles: ["src/price.ts"],
    });
    await db.insert(hypotheses).values({
      projectId,
      anomalyId: id,
      explainsTheFailure: true,
      rootCause: `${secretFor(projectId)} root cause`,
      suggestedFix: `${secretFor(projectId)} fix`,
      confidence: 0.8,
    });
  }
  // Poison: project 2 rows that point at A's anomaly id and are NEWER, so any
  // child read that filters by anomaly id alone would pick B's text for A.
  const later = new Date(Date.now() + 60_000);
  await db.insert(correlations).values({
    projectId: 2, anomalyId: ids.a, suspectedCommitSha: null, confidence: 0.1, reasoning: `${SECRET_B} poison`, implicatedFiles: [], createdAt: later,
  });
  await db.insert(hypotheses).values({
    projectId: 2, anomalyId: ids.a, explainsTheFailure: false, rootCause: `${SECRET_B} poison`, suggestedFix: `${SECRET_B} poison`, confidence: 0.1, createdAt: later,
  });

  // Console only: nothing leaves the process. Recorded per project.
  const console_ = [{ channel: "console" as const, url: null }];
  const alertsA = await sendPendingAlerts({ projectId: 1, targets: console_ });
  const alertsB = await sendPendingAlerts({ projectId: 2, targets: console_ });

  return { stored, rollup, detection, ids, classifiedA, classifiedB, bSeverityAfterA: afterA[0]?.severity ?? null, alertsA, alertsB };
}
