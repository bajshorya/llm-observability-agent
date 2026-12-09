/**
 * `pnpm checkup`: is this install working, and if not, what do I change?
 *
 * (Named checkup, not doctor: `pnpm doctor` is a pnpm built-in and shadows any script of that name.)
 *
 * Gathers facts and hands them to `checks.ts`, which decides what they mean.
 * It reads; it does not fix. Nothing here writes to the database, sends an
 * alert or spends model quota, with one deliberate exception: `--check-llm`
 * makes ONE tiny request to the configured provider, because "the key is set"
 * and "the key works" are different, and only the second one matters.
 *
 * The database is opened read-only and is never created: a diagnostic that
 * leaves an empty database behind would make the next run say "the database
 * exists" about something it just made.
 */

import "../close-pipe";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { parseArgs } from "node:util";
import Database from "better-sqlite3";
import { resolveDatabasePath } from "../db/path";
import { env, REPO_ROOT } from "../env";
import { createProvider } from "../llm";
import { evaluate, summarise, type Check, type Facts } from "./checks";

const USAGE = `
Check this install and say what to fix. Reads only; changes nothing.

Usage:
  pnpm checkup [options]

Options:
  --check-llm   Make one tiny request to the AI provider to prove the key works
                (uses one request of your quota)
  --json        Print the checks as JSON
  -h, --help    Show this message

Exit code is 1 when something would stop it working, so it can gate a script.
`.trim();

const KEY_VARIABLE: Record<string, string | null> = {
  stub: null,
  ollama: null,
  gemini: "GEMINI_API_KEY",
  nvidia: "NVIDIA_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
};

function keyPresent(variable: string | null): boolean {
  if (variable === null) return true;
  return Boolean((env as Record<string, unknown>)[variable]);
}

async function probeBackend(): Promise<Facts["backend"]> {
  const host = env.HOST === "0.0.0.0" || env.HOST === "::" ? "127.0.0.1" : env.HOST;
  const url = `http://${host}:${env.PORT}`;
  try {
    const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) return { url, reachable: false, lastIngestedLogAt: null, error: `HTTP ${response.status}` };
    const body = (await response.json()) as { lastIngestedLogAt?: string | null };
    return { url, reachable: true, lastIngestedLogAt: body.lastIngestedLogAt ? new Date(body.lastIngestedLogAt) : null };
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause?.code;
    return { url, reachable: false, lastIngestedLogAt: null, error: cause ?? (error instanceof Error ? error.message : String(error)) };
  }
}

function probeDatabase(): Facts["database"] {
  const path = resolveDatabasePath(env.DATABASE_URL);
  const empty = { path, exists: false, logs: 0, rollups: 0, anomalies: 0, realIncidents: 0 };
  if (!existsSync(path)) return empty;
  try {
    const db = new Database(path, { readonly: true, fileMustExist: true });
    try {
      // instance-wide: checkup diagnoses the install, so these count every project's rows.
      const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
      return {
        path,
        exists: true,
        logs: count("SELECT count(*) AS n FROM logs"),
        rollups: count("SELECT count(*) AS n FROM metrics_rollup"),
        anomalies: count("SELECT count(*) AS n FROM anomalies"),
        realIncidents: count("SELECT count(*) AS n FROM anomalies WHERE is_real_incident = 1"),
      };
    } finally {
      db.close();
    }
  } catch (error) {
    return { ...empty, exists: true, error: `could not read it: ${error instanceof Error ? error.message : String(error)}` };
  }
}

async function probeRepo(): Promise<Facts["repo"]> {
  if (env.GITHUB_REPO) {
    const base = (env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/$/, "");
    const headers: Record<string, string> = { accept: "application/vnd.github+json" };
    if (env.GITHUB_TOKEN) headers["authorization"] = `Bearer ${env.GITHUB_TOKEN}`;
    try {
      const response = await fetch(`${base}/repos/${env.GITHUB_REPO}`, { headers, signal: AbortSignal.timeout(6000) });
      if (response.ok) return { kind: "github", target: env.GITHUB_REPO, ok: true, detail: `${env.GITHUB_REPO} is reachable on GitHub${env.GITHUB_TOKEN ? "" : " (no token: 60 requests an hour)"}` };
      const hint =
        response.status === 404 ? "not found, or the token cannot see it (a private repository needs GITHUB_TOKEN)"
        : response.status === 401 ? "the token was rejected"
        : response.status === 403 ? "forbidden or rate limited"
        : `HTTP ${response.status}`;
      return { kind: "github", target: env.GITHUB_REPO, ok: false, detail: `${env.GITHUB_REPO}: ${hint}` };
    } catch (error) {
      return { kind: "github", target: env.GITHUB_REPO, ok: false, detail: `could not reach GitHub: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  const path = isAbsolute(env.TARGET_REPO_PATH) ? env.TARGET_REPO_PATH : resolve(REPO_ROOT, env.TARGET_REPO_PATH);
  if (existsSync(resolve(path, ".git"))) {
    const demo = path.endsWith("fixtures/orders-api");
    return { kind: "local", target: path, ok: true, detail: demo ? "using the built-in demo repository (not your code); set GITHUB_REPO or TARGET_REPO_PATH for yours" : `git checkout at ${path}` };
  }
  return { kind: "none", target: path, ok: null, detail: "no repository configured; incidents will not name a commit (optional)" };
}

function watchProcessRunning(): Promise<boolean | null> {
  return new Promise((done) => {
    execFile("pgrep", ["-f", "watch/cli"], (error, stdout) => {
      if (error && (error as { code?: unknown }).code === 1) return done(false);
      if (error) return done(null);
      done(stdout.trim().length > 0);
    });
  });
}

async function pingLlm(): Promise<Facts["llmPing"]> {
  const started = Date.now();
  try {
    const provider = createProvider();
    await provider.complete({ system: "Reply with the single word OK.", user: "ping", agent: "classifier", temperature: 0, maxOutputTokens: 16 });
    return { ok: true, ms: Date.now() - started, model: provider.model };
  } catch (error) {
    return { ok: false, ms: Date.now() - started, model: env.LLM_MODEL ?? env.LLM_PROVIDER, error: error instanceof Error ? error.message.slice(0, 200) : String(error) };
  }
}

const ICON = { ok: "✔", warn: "!", fail: "✘", skip: "-" } as const;
const COLOR = { ok: "\x1b[32m", warn: "\x1b[33m", fail: "\x1b[31m", skip: "\x1b[90m" } as const;

function print(checks: Check[]): void {
  const tty = process.stdout.isTTY;
  const paint = (status: Check["status"], text: string) => (tty ? `${COLOR[status]}${text}\x1b[0m` : text);
  const width = Math.max(...checks.map((c) => c.title.length));
  for (const c of checks) {
    console.log(`${paint(c.status, ICON[c.status])} ${c.title.padEnd(width)}  ${c.detail}`);
    if (c.fix && c.status !== "ok") console.log(`  ${" ".repeat(width)}  → ${c.fix}`);
    else if (c.fix && c.id === "ai") console.log(`  ${" ".repeat(width)}  → ${c.fix}`);
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { "check-llm": { type: "boolean" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" } },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }

  const [backend, repo, watchRunning] = await Promise.all([probeBackend(), probeRepo(), watchProcessRunning()]);
  const keyVariable = KEY_VARIABLE[env.LLM_PROVIDER] ?? null;
  const present = keyPresent(keyVariable);
  const llmPing = values["check-llm"] && env.LLM_PROVIDER !== "stub" && present ? await pingLlm() : null;

  const channels = [
    env.SLACK_WEBHOOK_URL && "slack",
    env.DISCORD_WEBHOOK_URL && "discord",
    env.ALERT_WEBHOOK_URL && "webhook",
    env.RESEND_API_KEY && env.EMAIL_FROM && env.EMAIL_TO && "email",
  ].filter((c): c is string => typeof c === "string");

  const facts: Facts = {
    now: new Date(),
    nodeMajor: Number(process.versions.node.split(".")[0]),
    envFile: existsSync(resolve(REPO_ROOT, ".env")),
    host: env.HOST,
    backend,
    database: probeDatabase(),
    ingestKeySet: Boolean(env.INGEST_API_KEY),
    dashboardPasswordSet: Boolean(process.env["DASHBOARD_PASSWORD"]?.trim()),
    provider: { name: env.LLM_PROVIDER, keyVariable, keyPresent: present, ollamaUrl: env.OLLAMA_BASE_URL },
    llmPing,
    channels,
    alertMinSeverity: env.ALERT_MIN_SEVERITY,
    repo,
    watchRunning,
  };

  const checks = evaluate(facts);
  const { failed, warned } = summarise(checks);

  if (values.json) {
    console.log(JSON.stringify({ failed, warned, checks }, null, 2));
  } else {
    print(checks);
    console.log(
      failed > 0 ? `\n${failed} problem${failed === 1 ? "" : "s"} to fix${warned ? `, ${warned} to look at` : ""}.`
      : warned > 0 ? `\nWorks, with ${warned} thing${warned === 1 ? "" : "s"} to look at.`
      : "\nAll good.",
    );
  }
  if (failed > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
