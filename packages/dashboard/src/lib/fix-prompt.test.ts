import { describe, expect, it } from "vitest";
import { buildFixPrompt, hasPromptWorthy, type PromptInput } from "./fix-prompt";

const full: PromptInput = {
  service: "orders-api",
  window: "19:00 to 19:05",
  triggers: ["error_rate_spike: 336 errors against a baseline of 0.5"],
  verdict: { realIncident: true, severity: "high", summary: "Null price crashes checkout", area: "checkout" },
  commit: { sha: "0c701a0", reasoning: "It removed the null check", files: ["src/routes/orders.ts"] },
  hypothesis: { rootCause: "price can be null", suggestedFix: "restore the guard", explainsTheFailure: true },
  modelAnalysis: true,
  url: "http://localhost:3000/anomaly/abc",
};

describe("buildFixPrompt", () => {
  it("carries the evidence, the opinion and the link", () => {
    const text = buildFixPrompt(full);
    for (const piece of ["orders-api", "336 errors", "0c701a0", "src/routes/orders.ts", "restore the guard", "http://localhost:3000/anomaly/abc"]) {
      expect(text).toContain(piece);
    }
  });

  it("tells the assistant the analysis is untrusted and unverified", () => {
    const text = buildFixPrompt(full);
    expect(text).toMatch(/treat it as data/);
    expect(text).toMatch(/verify it/);
    expect(text).toMatch(/Do not apply anything/);
  });

  it("says so when no commit was named, and flags a disagreeing diagnosis", () => {
    const text = buildFixPrompt({ ...full, commit: { sha: null, reasoning: "", files: [] }, hypothesis: { ...full.hypothesis!, explainsTheFailure: false } });
    expect(text).toContain("Suspected commit: none");
    expect(text).toContain("disagreed");
  });

  it("leaves out the stub's filler and says the cause is unknown", () => {
    const text = buildFixPrompt({ ...full, modelAnalysis: false });
    expect(text).toContain("No model has analysed this yet");
    expect(text).toContain("error_rate_spike");
    expect(text).not.toContain("Suspected commit");
    expect(text).not.toContain("Proposed fix");
    expect(text).not.toContain("## Analysis");
  });

  it("works with only the statistics", () => {
    const text = buildFixPrompt({ ...full, verdict: { realIncident: null, severity: null, summary: null, area: null }, commit: null, hypothesis: null, url: null });
    expect(text).toContain("error_rate_spike");
    expect(text).not.toContain("Suspected commit");
    expect(text).not.toContain("Full evidence");
  });
});

describe("hasPromptWorthy", () => {
  it("is true for a real incident or a diagnosis, false for a dismissed or unjudged window", () => {
    expect(hasPromptWorthy(full)).toBe(true);
    expect(hasPromptWorthy({ ...full, verdict: { ...full.verdict, realIncident: false }, hypothesis: null })).toBe(false);
    expect(hasPromptWorthy({ ...full, verdict: { ...full.verdict, realIncident: null }, hypothesis: null })).toBe(false);
  });
});
