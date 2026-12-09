/**
 * Every dashboard query, run for each of two tenants that share a database and
 * a service name (the backend's two-tenant fixture). A page scoped to one
 * project must never render the other's "tenant X secret", and a by-id read of
 * the other's anomaly answers null (the page's 404).
 *
 * The fixture writes through the backend's read-write client (a test file, so
 * the import-graph rule does not apply); the queries read through the
 * dashboard's own read-only handle, opened lazily on first use.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { projectScope, type ProjectScope } from "@obs/shared";
import { END, NOW, SECRET_A, SECRET_B, SERVICE, START, seedTwoTenants } from "@obs/backend/src/test/two-tenants";

const dir = mkdtempSync(join(tmpdir(), "obs-dash-tenancy-"));
const A = projectScope(1);
const B = projectScope(2);
let ids: { a: string; b: string; silentA: string };

beforeAll(async () => {
  process.env["DATABASE_URL"] = `file:${join(dir, "t.db")}`;
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  // The sha is never resolved against a repository here; the pages only print it.
  ({ ids } = await seedTwoTenants({ sha: "0c701a0".padEnd(40, "0") }));
  log.mockRestore();
}, 60_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Every export of queries.ts, called for one scope with the given anomaly id. */
async function everything(scope: ProjectScope, anomalyId: string) {
  const q = await import("./queries");
  return {
    listAnomalies: await q.listAnomalies(scope),
    listServices: await q.listServices(scope),
    getSeries: await q.getSeries(scope, SERVICE, START, END),
    getSeriesMany: await q.getSeriesMany(scope, [{ service: SERVICE, from: START, to: END }]),
    getAlerts: await q.getAlerts(scope, anomalyId),
    getAnomaly: await q.getAnomaly(scope, anomalyId),
    getCorrelation: await q.getCorrelation(scope, anomalyId),
    getHypothesis: await q.getHypothesis(scope, anomalyId),
    getLlmCalls: await q.getLlmCalls(scope, anomalyId),
    getFunnel: await q.getFunnel(scope),
    getWindowSample: await q.getWindowSample(scope, SERVICE, START, END, 1000),
    getCostSummary: await q.getCostSummary(scope),
    getIngestStatus: await q.getIngestStatus(scope, NOW),
    getServiceOverview: await q.getServiceOverview(scope, NOW),
  };
}

describe("dashboard queries across two tenants", () => {
  it("never return the other project's data, for every export", async () => {
    for (const [scope, own, other, id] of [
      [A, SECRET_A, SECRET_B, ids.a],
      [B, SECRET_B, SECRET_A, ids.b],
    ] as const) {
      const out = await everything(scope, id);
      const text = JSON.stringify(out);
      expect(text).toContain(own);
      expect(text).not.toContain(other);
      expect(out.getAnomaly?.id).toBe(id);
      expect(out.getCorrelation?.reasoning).toBe(`${own} reasoning`);
      expect(out.getHypothesis?.rootCause).toBe(`${own} root cause`);
      expect(out.getLlmCalls).toHaveLength(1);
      expect(out.getAlerts.length).toBeGreaterThan(0);
      expect(out.getWindowSample.every((s) => s.message.startsWith(own))).toBe(true);
    }
  });

  it("keeps the series of same-named services apart", async () => {
    const q = await import("./queries");
    const at = new Date("2026-12-01T09:00:00Z").getTime();
    const point = async (scope: ProjectScope) =>
      (await q.getSeries(scope, SERVICE, START, END)).find((p) => p.bucketStart.getTime() === at)?.requestCount;
    expect(await point(A)).toBe(10);
    expect(await point(B)).toBe(20);
  });

  it("answers null or empty for the other project's anomaly id", async () => {
    const q = await import("./queries");
    expect(await q.getAnomaly(A, ids.b)).toBeNull();
    expect(await q.getAnomaly(B, ids.a)).toBeNull();
    expect(await q.getAnomaly(B, ids.silentA)).toBeNull();
    expect(await q.getCorrelation(A, ids.b)).toBeNull();
    expect(await q.getHypothesis(A, ids.b)).toBeNull();
    expect(await q.getLlmCalls(A, ids.b)).toEqual([]);
    expect(await q.getAlerts(A, ids.b)).toEqual([]);
    // Project 2's poison rows hang off A's id; B's scope must not reveal them either way.
    const leak = JSON.stringify(await everything(B, ids.a));
    expect(leak).not.toContain(SECRET_A);
  });

  it("counts per project", async () => {
    const q = await import("./queries");
    expect((await q.getFunnel(A)).anomalies).toBe(2);
    expect((await q.getFunnel(B)).anomalies).toBe(1);
    expect((await q.listAnomalies(B)).map((r) => r.id)).toEqual([ids.b]);
  });
});
