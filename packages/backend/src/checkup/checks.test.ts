import { describe, expect, it } from "vitest";
import { evaluate, summarise, type Facts } from "./checks";

const now = new Date("2026-12-08T12:00:00Z");

const healthy: Facts = {
  now,
  nodeMajor: 24,
  envFile: true,
  host: "127.0.0.1",
  backend: { url: "http://127.0.0.1:4000", reachable: true, lastIngestedLogAt: new Date("2026-12-08T11:59:00Z") },
  database: { path: "/x/dev.db", exists: true, logs: 5000, rollups: 120, anomalies: 2, realIncidents: 1 },
  ingestKeySet: false,
  dashboardPasswordSet: false,
  provider: { name: "stub", keyVariable: null, keyPresent: false, ollamaUrl: "http://localhost:11434" },
  llmPing: null,
  channels: ["slack"],
  alertMinSeverity: "high",
  repo: { kind: "local", target: "./repo", ok: true, detail: "git checkout found" },
  watchRunning: true,
};

const by = (facts: Facts, id: string) => evaluate(facts).find((c) => c.id === id)!;

describe("checkup checks", () => {
  it("passes a healthy install", () => {
    const checks = evaluate(healthy);
    expect(checks.filter((c) => c.status === "fail" || c.status === "warn")).toEqual([]);
    expect(summarise(checks)).toEqual({ failed: 0, warned: 0 });
  });

  it("fails when the backend is down and tells the user how to start it", () => {
    const c = by({ ...healthy, backend: { ...healthy.backend, reachable: false, error: "ECONNREFUSED" } }, "backend");
    expect(c.status).toBe("fail");
    expect(c.detail).toContain("ECONNREFUSED");
    expect(c.fix).toContain("pnpm backend");
  });

  it("skips the ingest check rather than guessing when the backend is down", () => {
    expect(by({ ...healthy, backend: { ...healthy.backend, reachable: false } }, "ingest").status).toBe("skip");
  });

  it("warns when no log has ever arrived", () => {
    const c = by({ ...healthy, backend: { ...healthy.backend, lastIngestedLogAt: null } }, "ingest");
    expect(c.status).toBe("warn");
    expect(c.fix).toContain("pnpm demo");
  });

  it("warns when logs stopped arriving, with the age", () => {
    const c = by({ ...healthy, backend: { ...healthy.backend, lastIngestedLogAt: new Date("2026-12-08T09:00:00Z") } }, "ingest");
    expect(c.status).toBe("warn");
    expect(c.detail).toBe("latest log 3 h ago");
  });

  it("explains a database that is missing, including the Docker trap", () => {
    const c = by({ ...healthy, database: { ...healthy.database, exists: false } }, "database");
    expect(c.status).toBe("fail");
    expect(c.fix).toContain("Docker");
  });

  it("warns when logs exist but detection never ran", () => {
    const c = by({ ...healthy, database: { ...healthy.database, rollups: 0 } }, "detection");
    expect(c.status).toBe("warn");
    expect(c.fix).toContain("pnpm watch");
  });

  it("fails when the chosen AI provider has no key, naming the variable", () => {
    const c = by({ ...healthy, provider: { name: "gemini", keyVariable: "GEMINI_API_KEY", keyPresent: false, ollamaUrl: "" } }, "ai");
    expect(c.status).toBe("fail");
    expect(c.detail).toContain("GEMINI_API_KEY");
  });

  it("reports a configured provider as untested until --check-llm is used", () => {
    const facts = { ...healthy, provider: { name: "gemini", keyVariable: "GEMINI_API_KEY", keyPresent: true, ollamaUrl: "" } };
    expect(by(facts, "ai").detail).toContain("not tested");
    expect(by({ ...facts, llmPing: { ok: true, ms: 800, model: "m" } }, "ai").detail).toContain("answered in 800 ms");
    const failed = by({ ...facts, llmPing: { ok: false, ms: 5, model: "m", error: "HTTP 429" } }, "ai");
    expect(failed.status).toBe("fail");
    expect(failed.detail).toContain("HTTP 429");
  });

  it("warns that alerts only print when no channel is configured", () => {
    const c = by({ ...healthy, channels: [] }, "alerts");
    expect(c.status).toBe("warn");
    expect(c.fix).toContain("pnpm alert --test");
  });

  it("fails exposure only when listening publicly without the protections", () => {
    expect(by(healthy, "exposure").status).toBe("ok");
    const open = by({ ...healthy, host: "0.0.0.0" }, "exposure");
    expect(open.status).toBe("fail");
    expect(open.detail).toContain("INGEST_API_KEY and DASHBOARD_PASSWORD");
    expect(by({ ...healthy, host: "0.0.0.0", ingestKeySet: true, dashboardPasswordSet: true }, "exposure").status).toBe("ok");
  });

  it("treats an old Node as a warning and a very old one as a failure", () => {
    expect(by({ ...healthy, nodeMajor: 22 }, "node").status).toBe("warn");
    expect(by({ ...healthy, nodeMajor: 18 }, "node").status).toBe("fail");
  });
});
