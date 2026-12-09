import { describe, expect, it } from "vitest";
import { ingestHealth, sendSnippets } from "./first-run";

const now = new Date("2026-12-07T12:00:00Z");
const minutesAgo = (n: number) => new Date(now.getTime() - n * 60_000);

describe("ingestHealth", () => {
  it("is receiving within two minutes, quiet within thirty, stale after", () => {
    expect(ingestHealth(minutesAgo(0), now)).toBe("receiving");
    expect(ingestHealth(minutesAgo(2), now)).toBe("receiving");
    expect(ingestHealth(minutesAgo(10), now)).toBe("quiet");
    expect(ingestHealth(minutesAgo(31), now)).toBe("stale");
  });
});

describe("sendSnippets", () => {
  it("stamps the curl example with the current time so it can be pasted as is", () => {
    const { curl } = sendSnippets({ now, hasKey: false });
    expect(curl).toContain('"timestamp":"2026-12-07T12:00:00.000Z"');
    expect(curl).toContain("http://localhost:4000/ingest");
  });

  it("shows an auth header only when a key is set, and only as a placeholder", () => {
    const open = sendSnippets({ now, hasKey: false });
    expect(open.curl + open.otlp + open.node).not.toMatch(/authorization|Authorization|apiKey/);

    const closed = sendSnippets({ now, hasKey: true });
    expect(closed.curl).toContain("authorization: Bearer <INGEST_API_KEY>");
    expect(closed.otlp).toContain("Authorization=Bearer <INGEST_API_KEY>");
    expect(closed.node).toContain("apiKey: process.env.INGEST_API_KEY");
  });

  it("imports os whenever the Python snippet reads os.environ", () => {
    const open = sendSnippets({ now, hasKey: false });
    expect(open.python).not.toContain("os.environ");
    expect(open.python).not.toContain("import os");

    const closed = sendSnippets({ now, hasKey: true });
    expect(closed.python).toContain('os.environ["INGEST_API_KEY"]');
    // Pasted as-is, the snippet must run: the import comes before the use.
    expect(closed.python.indexOf("import os")).toBeGreaterThanOrEqual(0);
    expect(closed.python.indexOf("import os")).toBeLessThan(closed.python.indexOf("os.environ"));
  });

  it("follows a custom backend url and strips a trailing slash", () => {
    const { curl, otlp, node } = sendSnippets({ now, hasKey: false, backendUrl: "https://obs.example.com/" });
    expect(curl).toContain("https://obs.example.com/ingest");
    expect(otlp).toContain("OTEL_EXPORTER_OTLP_LOGS_ENDPOINT=https://obs.example.com/v1/logs");
    expect(node).toContain('url: "https://obs.example.com/ingest"');
  });
});
