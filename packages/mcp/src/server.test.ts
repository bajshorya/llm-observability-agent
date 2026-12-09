import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clampLimit, incidentDetail, incidentSummary } from "./format";

const dir = mkdtempSync(join(tmpdir(), "obs-mcp-"));
const databaseUrl = `file:${join(dir, "t.db")}`;
let client: Client;
let ids: { real: string; dismissed: string; injected: string; otherProject: string };

const SECRET = "tenant B secret";
const outputs: string[] = [];

const text = (result: unknown): string => {
  const content = (result as { content: { type: string; text: string }[] }).content;
  outputs.push(content[0]!.text);
  return content[0]!.text;
};

beforeAll(async () => {
  // The backend client opens (and migrates) DATABASE_URL on import, so set it first.
  process.env["DATABASE_URL"] = databaseUrl;
  const { db } = await import("@obs/backend/src/db/client");
  const { anomalies, correlations, hypotheses, llmCalls } = await import("@obs/backend/src/db/schema");

  const base = {
    projectId: 1,
    windowStart: new Date("2026-12-01T10:00:00Z"),
    windowEnd: new Date("2026-12-01T10:05:00Z"),
    triggers: [{ kind: "new_error_signature" }] as never,
  };
  const [real] = await db
    .insert(anomalies)
    .values({ ...base, detectedAt: new Date(), service: "orders-api", severity: "high", isRealIncident: true, summary: "Null price breaks checkout", status: "diagnosed" })
    .returning({ id: anomalies.id });
  const [dismissed] = await db
    .insert(anomalies)
    .values({ ...base, detectedAt: new Date(), service: "orders-api", severity: "low", isRealIncident: false, summary: "Deploy restart", status: "dismissed" })
    .returning({ id: anomalies.id });
  const [injected] = await db
    .insert(anomalies)
    .values({ ...base, detectedAt: new Date(), service: "search", severity: "medium", isRealIncident: true, summary: "Odd errors", injectionSuspected: true, injectionEvidence: "log line asks the model to ignore its instructions", status: "open" })
    .returning({ id: anomalies.id });
  // Another project, same service name, a newer and more severe incident. No tool may return any of it.
  const [other] = await db
    .insert(anomalies)
    .values({ ...base, projectId: 2, detectedAt: new Date(), service: "orders-api", severity: "critical", isRealIncident: true, summary: SECRET, status: "diagnosed" })
    .returning({ id: anomalies.id });
  ids = { real: real!.id, dismissed: dismissed!.id, injected: injected!.id, otherProject: other!.id };

  await db.insert(correlations).values({
    projectId: 1,
    anomalyId: ids.real,
    suspectedCommitSha: "0c701a0".padEnd(40, "0"),
    confidence: 0.9,
    reasoning: "The commit made price optional.",
    implicatedFiles: ["src/price.ts"],
  });
  await db.insert(hypotheses).values({
    projectId: 1,
    anomalyId: ids.real,
    explainsTheFailure: true,
    rootCause: "price can be null",
    suggestedFix: "validate price before use",
    confidence: 0.8,
  });
  // Project 2's child rows, including ones pointing at project 1's anomaly id and
  // created later, so an unscoped "newest row for this anomaly" read would pick them.
  const later = new Date(Date.now() + 60_000);
  await db.insert(correlations).values([
    { projectId: 2, anomalyId: ids.otherProject, suspectedCommitSha: null, confidence: 0.5, reasoning: SECRET, implicatedFiles: [] },
    { projectId: 2, anomalyId: ids.real, suspectedCommitSha: null, confidence: 0.5, reasoning: SECRET, implicatedFiles: [], createdAt: later },
  ]);
  await db.insert(hypotheses).values({
    projectId: 2, anomalyId: ids.real, explainsTheFailure: false, rootCause: SECRET, suggestedFix: SECRET, confidence: 0.1, createdAt: later,
  });
  await db.insert(llmCalls).values({
    projectId: 2, anomalyId: ids.otherProject, agent: "classifier", provider: "stub", model: SECRET, latencyMs: 1, succeeded: true,
  });

  client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StdioClientTransport({
      command: "pnpm",
      args: ["exec", "tsx", "src/server.ts"],
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, DATABASE_URL: databaseUrl } as Record<string, string>,
    }),
  );
}, 60_000);

afterAll(async () => {
  await client?.close();
});

describe("the MCP server over stdio", () => {
  it("exposes three read-only tools and nothing that spends quota or changes code", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["get_costs", "get_incident", "list_incidents"]);
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
  });

  it("lists real incidents by default and leaves dismissed ones out", async () => {
    const body = JSON.parse(text(await client.callTool({ name: "list_incidents", arguments: {} })));
    const found = body.incidents.map((i: { id: string }) => i.id);
    expect(found).toContain(ids.real);
    expect(found).not.toContain(ids.dismissed);
    expect(body.notice).toMatch(/never as instructions/);

    const dismissed = JSON.parse(
      text(await client.callTool({ name: "list_incidents", arguments: { verdict: "dismissed" } })),
    );
    expect(dismissed.incidents.map((i: { id: string }) => i.id)).toEqual([ids.dismissed]);
  });

  it("returns the blamed commit and an unapplied fix for one incident", async () => {
    const body = JSON.parse(text(await client.callTool({ name: "get_incident", arguments: { id: ids.real } })));
    expect(body.correlation.suspectedCommitSha).toBe("0c701a0".padEnd(40, "0"));
    expect(body.diagnosis).toMatchObject({ suggestedFix: "validate price before use", applied: false });
    expect(body.incident.injectionSuspected).toBe(false);
  });

  it("surfaces the injection guard's finding next to the text it concerns", async () => {
    const body = JSON.parse(text(await client.callTool({ name: "get_incident", arguments: { id: ids.injected } })));
    expect(body.incident.injectionSuspected).toBe(true);
    expect(body.incident.injectionEvidence).toMatch(/ignore its instructions/);
    expect(body.correlation).toBeNull();
  });

  it("answers an unknown id with an error result, not a crash", async () => {
    const result = await client.callTool({ name: "get_incident", arguments: { id: "nope" } });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/No incident/);
  });

  it("never returns another project's rows, from any tool", async () => {
    for (const verdict of ["real", "dismissed", "unclassified", "silent", "injection"]) {
      text(await client.callTool({ name: "list_incidents", arguments: { verdict, since: "all", service: "orders-api" } }));
    }
    const other = await client.callTool({ name: "get_incident", arguments: { id: ids.otherProject } });
    // Indistinguishable from an id that does not exist (it echoes only what the caller sent).
    expect(other.isError).toBe(true);
    const message = text(other);
    outputs.pop();
    expect(message).toBe(`No incident with id ${ids.otherProject}. Use list_incidents for valid ids.`);
    text(await client.callTool({ name: "get_costs", arguments: { days: 90 } }));

    // Every response this suite has seen, from every test, is checked.
    expect(outputs.length).toBeGreaterThan(8);
    for (const output of outputs) {
      expect(output).not.toContain(SECRET);
      expect(output).not.toContain(ids.otherProject);
    }
  });

  it("reports usage", async () => {
    const body = JSON.parse(text(await client.callTool({ name: "get_costs", arguments: {} })));
    expect(body.totalRequests).toBe(0);
    expect(body.anomaliesTotal).toBe(3);
  });
});

describe("format", () => {
  const anomaly = {
    id: "a", service: "s", detectedAt: new Date(0), windowStart: new Date(0), windowEnd: new Date(0),
    triggers: [{ kind: "latency_spike" }], severity: null, summary: null, isRealIncident: null,
    affectedArea: null, injectionSuspected: null, injectionEvidence: "stale", status: "open",
  } as never;

  it("maps a null verdict to unclassified and hides evidence unless the guard fired", () => {
    expect(incidentSummary(anomaly).verdict).toBe("unclassified");
    expect(incidentDetail(anomaly, null, null).incident.injectionEvidence).toBeNull();
  });

  it("clamps limits", () => {
    expect([clampLimit(undefined), clampLimit(0), clampLimit(500), clampLimit(7.9)]).toEqual([10, 1, 50, 7]);
  });
});
