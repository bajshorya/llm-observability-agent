/**
 * Two tenants, one database: nothing scoped to one project may return the
 * other's data. The fixture (test/two-tenants.ts) gives both projects a
 * service called "orders-api" with identical timestamps; project 1's errors say
 * "tenant A secret", project 2's "tenant B secret". Every read below is made
 * for one project and must never contain the other's secret.
 *
 * Runs on a scratch file database: db/client opens DATABASE_URL on import, so
 * it is set before anything is imported. Correlation and diagnosis read a
 * throwaway git repository with one commit, built here.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { projectScope } from "@obs/shared";
import { END, NOW, RATE, SECRET_A, SECRET_B, SERVICE, SILENT_SERVICE, seedTwoTenants, twoTenantEntries } from "./test/two-tenants";

const dir = mkdtempSync(join(tmpdir(), "obs-tenancy-"));
const repo = join(dir, "repo");
const A = projectScope(1);
const B = projectScope(2);
const json = (value: unknown) => JSON.stringify(value);

type Seed = Awaited<ReturnType<typeof seedTwoTenants>>;
let seed: Seed;
let sha: string;

beforeAll(async () => {
  process.env["DATABASE_URL"] = `file:${join(dir, "t.db")}`;

  // One commit, inside the 48 h lookback before the incident window.
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], {
      env: { ...process.env, GIT_AUTHOR_DATE: "2026-12-01T09:30:00Z", GIT_COMMITTER_DATE: "2026-12-01T09:30:00Z" },
      encoding: "utf8",
    }).trim();
  execFileSync("git", ["init", "-q", repo]);
  writeFileSync(join(repo, "price.ts"), "export const price = (p: number | null) => p ?? 0;\n");
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-q", "-m", "make price optional");
  sha = git("rev-parse", "HEAD");

  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  seed = await seedTwoTenants({ sha });
  log.mockRestore();
}, 60_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("ingest", () => {
  it("stores every entry under the project it was given", async () => {
    expect(seed.stored[1].rejected).toBe(0);
    expect(seed.stored[2].rejected).toBe(0);
    const { db } = await import("./db/client");
    const counts = db.$client
      .prepare("SELECT project_id AS p, count(*) AS n, sum(message LIKE '%tenant B secret%') AS b, sum(message LIKE '%tenant A secret%') AS a FROM logs GROUP BY project_id ORDER BY p")
      .all() as { p: number; n: number; a: number; b: number }[];
    expect(counts.map((c) => [c.p, c.n])).toEqual([[1, seed.stored[1].accepted], [2, seed.stored[2].accepted]]);
    expect(counts[0]!.b).toBe(0);
    expect(counts[1]!.a).toBe(0);
  });

  it("namespaces idempotency keys by project", async () => {
    const { IdempotencyCache, idempotencyCacheKey } = await import("./routes/idempotency");
    const key = "same-client-key-0001";
    expect(idempotencyCacheKey(1, key)).not.toBe(idempotencyCacheKey(2, key));
    const cache = new IdempotencyCache();
    cache.set(idempotencyCacheKey(1, key), { status: 200, body: { secret: SECRET_A } }, 0);
    expect(cache.get(idempotencyCacheKey(2, key), 1)).toBeNull();
    expect(cache.get(idempotencyCacheKey(1, key), 1)).not.toBeNull();
  });

  it("keys deploy identity by project", async () => {
    const Fastify = (await import("fastify")).default;
    const { registerDeploysRoute } = await import("./routes/deploys");
    const { env } = await import("./env");
    const { db } = await import("./db/client");
    const { deploys } = await import("./db/schema");
    const app = Fastify();
    registerDeploysRoute(app);
    const post = () =>
      app.inject({
        method: "POST",
        url: "/deploys",
        headers: env.INGEST_API_KEY ? { authorization: `Bearer ${env.INGEST_API_KEY}` } : {},
        payload: { service: SERVICE, sha, environment: "production", deployedAt: "2026-12-01T09:31:00Z" },
      });

    expect((await post()).statusCode).toBe(201); // self-host: project 1
    // Project 2 deploying the same sha of a same-named service is its own row.
    const other = await db
      .insert(deploys)
      .values({ projectId: 2, service: SERVICE, sha, environment: "production", deployedAt: new Date("2026-12-01T09:31:00Z") })
      .onConflictDoNothing({ target: [deploys.projectId, deploys.service, deploys.sha, deploys.environment] })
      .returning({ id: deploys.id });
    expect(other).toHaveLength(1);
    const again = await post();
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ duplicate: true });
    await app.close();
  });
});

describe("rollup", () => {
  it("keeps same-named services as two series, counts not blended", async () => {
    const { db } = await import("./db/client");
    const series = db.$client
      .prepare("SELECT project_id AS p, request_count AS n FROM metrics_rollup WHERE service = ? AND endpoint = '' AND bucket_start = ? ORDER BY p")
      .all(SERVICE, Date.parse("2026-12-01T09:00:00Z")) as { p: number; n: number }[];
    expect(series.map((r) => [r.p, r.n])).toEqual([[1, RATE[1]], [2, RATE[2]]]);
    expect(seed.rollup.logsRead).toBe(seed.stored[1].accepted + seed.stored[2].accepted);
  });
});

describe("detection", () => {
  it("opens one anomaly per project for the same service, never merged", () => {
    const orders = seed.detection.services.filter((r) => r.service === SERVICE);
    expect(orders.map((r) => [r.projectId, r.action]).sort()).toEqual([[1, "created"], [2, "created"]]);
    expect(seed.ids.a).not.toBe(seed.ids.b);
  });

  it("stores each anomaly under its own project, and B's errors never extend A's", async () => {
    const { db } = await import("./db/client");
    const { runDetection } = await import("./detection/engine");
    const rows = db.$client.prepare("SELECT id, project_id AS p, window_end AS e FROM anomalies").all() as { id: string; p: number; e: number }[];
    expect(rows.find((r) => r.id === seed.ids.a)!.p).toBe(1);
    expect(rows.find((r) => r.id === seed.ids.b)!.p).toBe(2);

    // A second run over project 2 only: B's incident extends B's row; A's stays put.
    const beforeA = rows.find((r) => r.id === seed.ids.a)!.e;
    const rerun = await runDetection({ now: NOW, scope: B });
    expect(rerun.services.every((r) => r.projectId === 2)).toBe(true);
    const ordersB = rerun.services.find((r) => r.service === SERVICE)!;
    expect(ordersB.anomalyId).toBe(seed.ids.b);
    const afterA = (db.$client.prepare("SELECT window_end AS e, project_id AS p FROM anomalies WHERE id = ?").get(seed.ids.a) as { e: number; p: number });
    expect(afterA).toEqual({ e: beforeA, p: 1 });
  });

  it("finds A's silent service although B's service of the same name is live", () => {
    const silent = seed.detection.silent.map((r) => [r.projectId, r.service]);
    expect(silent).toEqual([[1, SILENT_SERVICE]]);
    const billingB = seed.detection.services.find((r) => r.projectId === 2 && r.service === SILENT_SERVICE)!;
    expect(billingB.skippedReason).toBeUndefined();
    const billingA = seed.detection.services.find((r) => r.projectId === 1 && r.service === SILENT_SERVICE)!;
    expect(billingA.skippedReason).toMatch(/silent/);
  });
});

describe("classification", () => {
  it("renders each project's evidence from its own rows, and nothing for the other's id", async () => {
    const { db } = await import("./db/client");
    const { renderContextForAnomaly } = await import("./classification/evidence");
    const a = await renderContextForAnomaly(db, A, seed.ids.a);
    const b = await renderContextForAnomaly(db, B, seed.ids.b);
    expect(a!.context).toContain(SECRET_A);
    expect(a!.context).not.toContain(SECRET_B);
    expect(b!.context).toContain(SECRET_B);
    expect(b!.context).not.toContain(SECRET_A);
    expect(await renderContextForAnomaly(db, A, seed.ids.b)).toBeNull();
    expect(await renderContextForAnomaly(db, B, seed.ids.a)).toBeNull();
  });

  it("the CLI-side render honours a scope the same way", async () => {
    const { renderContextForAnomaly } = await import("./classification/classify");
    expect(await renderContextForAnomaly(seed.ids.b, A)).toBeNull();
    expect((await renderContextForAnomaly(seed.ids.a, A))!.context).not.toContain(SECRET_B);
  });

  it("classifies only the requested project, and charges each call to it", async () => {
    expect(seed.classifiedA.outcomes.map((o) => o.anomalyId)).toEqual([seed.ids.a]);
    expect(seed.bSeverityAfterA).toBeNull();
    expect(seed.classifiedB.outcomes.map((o) => o.anomalyId)).toEqual([seed.ids.b]);
    expect(json(seed.classifiedA)).not.toContain(SECRET_B);
    expect(json(seed.classifiedB)).not.toContain(SECRET_A);

    const { db } = await import("./db/client");
    const calls = db.$client.prepare("SELECT anomaly_id AS id, project_id AS p FROM llm_calls").all() as { id: string; p: number }[];
    expect(calls).toHaveLength(2);
    expect(calls.find((c) => c.id === seed.ids.a)!.p).toBe(1);
    expect(calls.find((c) => c.id === seed.ids.b)!.p).toBe(2);

    const { llmUsageSummary } = await import("./llm/calls");
    expect((await llmUsageSummary(1)).reduce((n, r) => n + r.calls, 0)).toBe(1);
    expect((await llmUsageSummary(2)).reduce((n, r) => n + r.calls, 0)).toBe(1);
  });

  it("scoped funnels and counts see only their project", async () => {
    const { anomalyCount, classificationFunnel } = await import("./classification/classify");
    const { realIncidentCount, correlationFunnel } = await import("./correlation/correlate");
    const { attributedCount, diagnosisFunnel } = await import("./diagnosis/diagnose");
    expect(await anomalyCount(A)).toBe(2); // orders-api + silent billing
    expect(await anomalyCount(B)).toBe(1);
    expect(await realIncidentCount(B)).toBe(1);
    expect((await correlationFunnel(B)).correlated).toBe(2); // B's own row and its poison row
    expect((await correlationFunnel(A)).correlated).toBe(1);
    expect(await attributedCount(A)).toBe(1);
    for (const scope of [A, B]) {
      const other = scope === A ? SECRET_B : SECRET_A;
      expect(json([await classificationFunnel(scope), await diagnosisFunnel(scope)])).not.toContain(other);
    }
  });
});

describe("correlation and diagnosis", () => {
  it("renders the correlation packet per project, and not the other's incident", async () => {
    const { renderContextForIncident } = await import("./correlation/correlate");
    const opts = { repoPath: repo };
    const a = await renderContextForIncident(seed.ids.a, opts, {}, A);
    const b = await renderContextForIncident(seed.ids.b, opts, {}, B);
    expect(a!.context).toContain(SECRET_A);
    expect(a!.context).not.toContain(SECRET_B);
    expect(b!.context).not.toContain(SECRET_A);
    expect(a!.candidateCount).toBe(1);
    expect(await renderContextForIncident(seed.ids.b, opts, {}, A)).toBeNull();
    expect(await renderContextForIncident(seed.ids.a, opts, {}, B)).toBeNull();
    // Default "newest incident" lookup stays in the scope.
    expect((await renderContextForIncident(undefined, { ...opts, scope: A }))!.anomalyId).toBe(seed.ids.a);
  });

  it("renders the diagnosis packet from the anomaly's own project's correlation", async () => {
    const { renderDiagnosisFor } = await import("./diagnosis/diagnose");
    const opts = { repoPath: repo };
    const a = await renderDiagnosisFor(seed.ids.a, opts, undefined, A);
    expect(a!.sha).toBe(sha);
    expect(a!.context).toContain(SECRET_A);
    expect(a!.context).not.toContain(SECRET_B); // the newer poison row is project 2's
    const b = await renderDiagnosisFor(seed.ids.b, opts, undefined, B);
    expect(b!.context).not.toContain(SECRET_A);
    expect(await renderDiagnosisFor(seed.ids.b, opts, undefined, A)).toBeNull();
    expect(await renderDiagnosisFor(seed.ids.a, opts, undefined, B)).toBeNull();
  });
});

describe("alerts", () => {
  it("selects and records each project's alerts separately", async () => {
    const idsA = new Set(seed.alertsA.map((o) => o.anomalyId));
    expect(idsA).toEqual(new Set([seed.ids.a, seed.ids.silentA]));
    expect(seed.alertsB.map((o) => o.anomalyId)).toEqual([seed.ids.b]);
    expect(seed.alertsA.every((o) => o.status === "sent")).toBe(true);
    expect(json(seed.alertsA)).not.toContain(SECRET_B);
    expect(json(seed.alertsB)).not.toContain(SECRET_A);

    const { db } = await import("./db/client");
    const rows = db.$client.prepare("SELECT anomaly_id AS id, project_id AS p FROM alerts").all() as { id: string; p: number }[];
    for (const row of rows) expect(row.p).toBe(row.id === seed.ids.b ? 2 : 1);

    // A scoped dry run over B finds nothing new to send and never A's.
    const { sendPendingAlerts } = await import("./alerting/notify");
    const dry = await sendPendingAlerts({ projectId: 2, dryRun: true, targets: [{ channel: "console", url: null }] });
    expect(dry).toEqual([]);
  });
});

describe("retention", () => {
  it("prunes one project's raw data without touching the other's, nor any verdict", async () => {
    const { db } = await import("./db/client");
    const { pruneOldData } = await import("./db/retention");
    const count = (sql: string) => (db.$client.prepare(sql).get() as { n: number }).n;
    const verdicts = () =>
      ["anomalies", "correlations", "hypotheses", "llm_calls", "alerts"].map((t) => count(`SELECT count(*) AS n FROM ${t}`));
    const logsB = count("SELECT count(*) AS n FROM logs WHERE project_id = 2");
    const rollupsB = count("SELECT count(*) AS n FROM metrics_rollup WHERE project_id = 2");
    const before = verdicts();

    const result = await pruneOldData({ projectId: 1, policy: { logDays: 1, rollupDays: 1 }, now: new Date("2027-01-01T00:00:00Z") });
    expect(result.logsDeleted).toBeGreaterThan(0);
    expect(count("SELECT count(*) AS n FROM logs WHERE project_id = 1")).toBe(0);
    expect(count("SELECT count(*) AS n FROM metrics_rollup WHERE project_id = 1")).toBe(0);
    expect(count("SELECT count(*) AS n FROM logs WHERE project_id = 2")).toBe(logsB);
    expect(count("SELECT count(*) AS n FROM metrics_rollup WHERE project_id = 2")).toBe(rollupsB);
    expect(verdicts()).toEqual(before);
  });
});

describe("per-project detection anchors", () => {
  // Projects 3 and 4 replay project 2's traffic shifted back 2 h and 4 h, so
  // their newest rollups lag the live projects'. Runs last: it adds projects.
  const HOUR = 3_600_000;
  const shifted = (ms: number) =>
    twoTenantEntries(2).map((e) => {
      const entry = e as { timestamp: string };
      return { ...entry, timestamp: new Date(Date.parse(entry.timestamp) - ms).toISOString() };
    });

  beforeAll(async () => {
    const { storeEntries } = await import("./routes/ingest");
    const { runRollup } = await import("./detection/rollup");
    await storeEntries(3, shifted(2 * HOUR));
    await storeEntries(4, shifted(4 * HOUR));
    await runRollup();
  });

  it("judges a lagging project on its own window, not the newest project's", async () => {
    const { runDetection } = await import("./detection/engine");
    const run = await runDetection({ now: NOW, scope: projectScope(3), skipSilence: true });
    const orders = run.services.find((r) => r.projectId === 3 && r.service === SERVICE)!;
    expect(orders.action).toBe("created");
    expect(orders.windowEnd.getTime()).toBe(END.getTime() - 2 * HOUR);
  });

  it("skips a project whose data stopped beyond the silence lookback, rather than re-judging it forever", async () => {
    const { runDetection } = await import("./detection/engine");
    const run = await runDetection({ now: NOW });
    expect(run.services.some((r) => r.projectId === 4)).toBe(false);
    expect(run.silent.some((r) => r.projectId === 4)).toBe(false);
    expect((await runDetection({ now: NOW, scope: projectScope(4) })).services).toEqual([]);
  });
});
