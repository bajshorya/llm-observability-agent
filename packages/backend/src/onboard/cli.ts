/**
 * `pnpm onboard`: answer a few questions, get a working .env.
 *
 * Asks which AI to use, where alerts should go, which repository to match
 * commits against, and whether this will be reachable from other machines, then
 * edits `.env` in place (see envfile.ts: every line you wrote is kept).
 *
 * Careful with secrets: keys and URLs are read with the terminal echo muted,
 * written only to the file, and never printed back. The summary lists the NAMES
 * of the settings it changed, not their values, so it is safe to paste into a
 * chat. When you say the install will be reachable from other machines it
 * generates an ingest key and a dashboard password; read them from `.env`.
 *
 * Named onboard, not setup: `pnpm setup` is a pnpm built-in.
 *
 * It does not import ../env: that module validates the .env and exits on a bad
 * one, and a wizard has to be able to repair exactly that.
 */

import "../close-pipe";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { applyEnv, readEnv } from "./envfile";
import {
  ALERT_CHANNELS,
  changedKeys,
  isEmail,
  isGithubRepo,
  isHttpUrl,
  KEY_VARIABLE,
  planUpdates,
  PROVIDERS,
  type AlertChoice,
  type Answers,
  type Provider,
  type RepoChoice,
} from "./plan";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

const USAGE = `
Answer a few questions and get a working .env. Existing lines are kept.

Usage:
  pnpm onboard [options]

Options:
  --env <path>   Write this file instead of .env (for trying it out)
  -h, --help     Show this message
`.trim();

const DESCRIPTIONS: Record<Provider, string> = {
  stub: "no AI: statistics only, free, nothing leaves your machine",
  gemini: "Google Gemini (free tier, then pay per use): the most tested",
  nvidia: "NVIDIA NIM (free tier): good at naming commits, weaker at dismissing noise",
  openrouter: "OpenRouter (pay per use, many models): not measured",
  ollama: "a model on your own machine: free and private, but weaker",
};

let muted = false;
const output = new Writable({
  write(chunk, encoding, done) {
    if (!muted) process.stdout.write(chunk, encoding);
    done();
  },
});

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { env: { type: "string" }, help: { type: "boolean", short: "h" } } });
  if (values.help) {
    console.log(USAGE);
    return;
  }

  const envPath = values.env ? resolve(values.env) : resolve(REPO_ROOT, ".env");
  const example = resolve(REPO_ROOT, ".env.example");
  const hadFile = existsSync(envPath);
  const current = hadFile ? readFileSync(envPath, "utf8") : existsSync(example) ? readFileSync(example, "utf8") : "";
  const existing = readEnv(current);

  const rl = createInterface({ input: process.stdin, output, terminal: Boolean(process.stdin.isTTY) });
  const say = (text = "") => console.log(text);

  // An async iterator, not rl.question: with piped input, lines that arrive
  // before the next question is asked would be dropped.
  const lines = rl[Symbol.asyncIterator]();

  async function ask(question: string, options: { secret?: boolean; fallback?: string } = {}): Promise<string> {
    process.stdout.write(`${question}${options.fallback ? ` [${options.fallback}]` : ""} `);
    muted = Boolean(options.secret);
    const next = await lines.next();
    muted = false;
    if (options.secret) process.stdout.write("\n");
    if (next.done) throw new Error("\nInput ended before the questions were answered; nothing was written.");
    return next.value.trim() || options.fallback || "";
  }

  async function choose<T extends string>(question: string, options: readonly T[], describe: (o: T) => string, fallback: T): Promise<T> {
    say(`\n${question}`);
    options.forEach((o, i) => say(`  ${i + 1}) ${o.padEnd(11)} ${describe(o)}`));
    for (;;) {
      const raw = await ask("Choose a number or name", { fallback });
      const picked = options[Number(raw) - 1] ?? options.find((o) => o === raw.toLowerCase());
      if (picked) return picked;
      say(`  Pick one of: ${options.join(", ")}`);
    }
  }

  async function askValid(question: string, valid: (v: string) => boolean, hint: string, secret = false): Promise<string> {
    for (;;) {
      const answer = await ask(question, { secret });
      if (valid(answer)) return answer;
      say(`  ${hint}`);
    }
  }

  say(hadFile ? `Editing ${envPath}. Your existing lines are kept.` : `Creating ${envPath} from .env.example.`);

  // 1. The AI.
  const provider = await choose("Which AI should judge flagged windows?", PROVIDERS, (o) => DESCRIPTIONS[o], (existing["LLM_PROVIDER"] as Provider) ?? "stub");
  const answers: Answers = { provider, alert: "none", repo: { kind: "none" }, exposed: false };
  const keyVariable = KEY_VARIABLE[provider];
  if (keyVariable) {
    if (existing[keyVariable]) {
      say(`  ${keyVariable} is already set; keeping it.`);
    } else {
      const key = await ask(`  Paste your ${keyVariable} (hidden; Enter to add it later):`, { secret: true });
      if (key) answers.aiKey = key;
    }
  }
  if (provider !== "stub") {
    const budget = Number(await ask("  Most AI requests per day (a cap, so a bad day cannot become a bill):", { fallback: "15" }));
    answers.budget = Number.isFinite(budget) && budget > 0 ? Math.floor(budget) : 15;
  }

  // 2. Alerts.
  const alert: AlertChoice = await choose(
    "Where should alerts go?",
    ALERT_CHANNELS,
    (o) => ({ none: "nowhere: they print in the terminal", slack: "a Slack incoming webhook", discord: "a Discord channel webhook", webhook: "your own endpoint (JSON, optionally signed)", email: "email through Resend" })[o],
    "none",
  );
  answers.alert = alert;
  if (alert === "slack" || alert === "discord" || alert === "webhook") {
    answers.alertUrl = await askValid(`  Paste the ${alert} URL (hidden):`, isHttpUrl, "That is not an http(s) URL.", true);
  } else if (alert === "email") {
    const apiKey = await askValid("  Resend API key (hidden):", (v) => v.length > 0, "Required.", true);
    const from = await askValid("  Send from (an address on a domain you verified in Resend):", isEmail, "That is not an email address.");
    const to = await askValid("  Send to (comma-separated for several):", (v) => v.split(",").every((x) => isEmail(x.trim())), "Each one must be an email address.");
    answers.email = { apiKey, from, to: to.split(",").map((x) => x.trim()).join(",") };
  }

  // 3. Commits.
  const repoKind = await choose(
    "Which code should incidents be matched to?",
    ["none", "github", "local"] as const,
    (o) => ({ none: "skip it: incidents will not name a commit", github: "a repository on GitHub (owner/name)", local: "a git checkout on this machine" })[o],
    existing["GITHUB_REPO"] ? "github" : "none",
  );
  let repo: RepoChoice = { kind: "none" };
  if (repoKind === "github") {
    const name = await askValid("  Repository (owner/name):", isGithubRepo, "Use the form owner/name, for example acme/shop.");
    const token = await ask("  Read-only token for a private repository (hidden; Enter to skip):", { secret: true });
    repo = token ? { kind: "github", repo: name, token } : { kind: "github", repo: name };
  } else if (repoKind === "local") {
    const path = await askValid("  Path to the git checkout:", (v) => existsSync(resolve(v, ".git")), "No .git folder there. Give the path to the repository's root.");
    repo = { kind: "local", path: resolve(path) };
  }
  answers.repo = repo;

  // 4. Exposure.
  const exposed = (await ask("\nWill this be reachable from other machines or the internet? (y/N)", { fallback: "n" })).toLowerCase().startsWith("y");
  answers.exposed = exposed;
  rl.close();

  const updates = planUpdates(answers);
  // Keep a key that is already set when exposure was chosen again.
  if (exposed) for (const k of ["INGEST_API_KEY", "DASHBOARD_PASSWORD"]) if (existing[k]) delete updates[k];

  writeFileSync(envPath, applyEnv(current, updates), { mode: 0o600 });

  say(`\nWrote ${envPath}. Settings changed:`);
  for (const key of changedKeys(updates)) say(`  ${key}`);
  say("\nNext:");
  say("  pnpm checkup            see what is working and what is not");
  if (alert !== "none") say("  pnpm alert --test       prove the alert channel works");
  say("  docker compose up       or: pnpm backend, pnpm watch, pnpm dashboard");
  if (exposed) say("\nThe ingest key and dashboard password are in .env. Put HTTPS in front before exposing anything.");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
