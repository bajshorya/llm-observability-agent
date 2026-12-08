import { describe, expect, it } from "vitest";
import { applyEnv, formatValue, readEnv } from "./envfile";
import { isEmail, isGithubRepo, isHttpUrl, planUpdates, type Answers } from "./plan";

const base: Answers = { provider: "stub", alert: "none", repo: { kind: "none" }, exposed: false };

describe("applyEnv", () => {
  const sample = ["# a comment", "PORT=4000", "", "GEMINI_API_KEY=", "# GITHUB_REPO=owner/name", "LLM_PROVIDER=stub", ""].join("\n");

  it("replaces an active line in place and leaves the rest alone", () => {
    const out = applyEnv(sample, { GEMINI_API_KEY: "abc", LLM_PROVIDER: "gemini" });
    expect(out).toContain("# a comment\nPORT=4000\n\nGEMINI_API_KEY=abc\n");
    expect(out).toContain("LLM_PROVIDER=gemini");
  });

  it("switches on a commented example where it is", () => {
    const out = applyEnv(sample, { GITHUB_REPO: "me/app" });
    expect(out.split("\n")).toContain("GITHUB_REPO=me/app");
    expect(out).not.toContain("# GITHUB_REPO");
  });

  it("appends keys that do not exist, once, under a marker", () => {
    const out = applyEnv(sample, { WATCH_ARGS: "--llm --budget 15" });
    expect(out.trimEnd().endsWith('WATCH_ARGS="--llm --budget 15"')).toBe(true);
    expect(out.match(/Added by/g)).toHaveLength(1);
  });

  it("is idempotent", () => {
    const once = applyEnv(sample, { GEMINI_API_KEY: "abc", NEW_KEY: "x" });
    expect(applyEnv(once, { GEMINI_API_KEY: "abc", NEW_KEY: "x" })).toBe(once);
  });

  it("works on an empty file", () => {
    expect(applyEnv("", { A: "1" })).toContain("A=1");
  });
});

describe("formatValue / readEnv", () => {
  it("quotes only when needed, and round-trips", () => {
    expect(formatValue("plain-value_1")).toBe("plain-value_1");
    expect(formatValue("--llm --budget 15")).toBe('"--llm --budget 15"');
    expect(formatValue('a"b')).toBe('"a\\"b"');
    expect(readEnv('A=1\n# B=2\nC="x y"\n')).toEqual({ A: "1", C: "x y" });
  });
});

describe("planUpdates", () => {
  it("writes only the provider for the stub, and clears the watch flags", () => {
    expect(planUpdates(base)).toEqual({ LLM_PROVIDER: "stub", WATCH_ARGS: "" });
  });

  it("a real provider always carries a daily budget", () => {
    const u = planUpdates({ ...base, provider: "gemini", aiKey: "k" });
    expect(u).toMatchObject({ LLM_PROVIDER: "gemini", GEMINI_API_KEY: "k", WATCH_ARGS: "--llm --budget 15" });
    expect(planUpdates({ ...base, provider: "ollama", budget: 40 })["WATCH_ARGS"]).toBe("--llm --budget 40");
  });

  it("does not overwrite an existing key when none is given", () => {
    expect(planUpdates({ ...base, provider: "gemini" })).not.toHaveProperty("GEMINI_API_KEY");
  });

  it("maps each alert channel to its own variable", () => {
    expect(planUpdates({ ...base, alert: "slack", alertUrl: "https://x" })["SLACK_WEBHOOK_URL"]).toBe("https://x");
    expect(planUpdates({ ...base, alert: "discord", alertUrl: "https://x" })["DISCORD_WEBHOOK_URL"]).toBe("https://x");
    expect(planUpdates({ ...base, alert: "webhook", alertUrl: "https://x" })["ALERT_WEBHOOK_URL"]).toBe("https://x");
    const email = planUpdates({ ...base, alert: "email", email: { apiKey: "k", from: "a@b.co", to: "c@d.co" } });
    expect(email).toMatchObject({ RESEND_API_KEY: "k", EMAIL_FROM: "a@b.co", EMAIL_TO: "c@d.co" });
  });

  it("maps the repository choices", () => {
    expect(planUpdates({ ...base, repo: { kind: "github", repo: "me/app", token: "t" } })).toMatchObject({ GITHUB_REPO: "me/app", GITHUB_TOKEN: "t" });
    expect(planUpdates({ ...base, repo: { kind: "local", path: "/src/app" } })["TARGET_REPO_PATH"]).toBe("/src/app");
  });

  it("generates an ingest key and a dashboard password only when exposed", () => {
    expect(planUpdates(base)).not.toHaveProperty("INGEST_API_KEY");
    let n = 0;
    const u = planUpdates({ ...base, exposed: true }, () => `secret-${++n}`);
    expect(u).toMatchObject({ INGEST_API_KEY: "secret-1", DASHBOARD_PASSWORD: "secret-2" });
  });
});

describe("validators", () => {
  it("accepts and rejects the obvious cases", () => {
    expect(isGithubRepo("owner/name")).toBe(true);
    expect(isGithubRepo("https://github.com/owner/name")).toBe(false);
    expect(isHttpUrl("https://hooks.slack.com/x")).toBe(true);
    expect(isHttpUrl("hooks.slack.com")).toBe(false);
    expect(isEmail("a@b.co")).toBe(true);
    expect(isEmail("nope")).toBe(false);
  });
});
