/**
 * `pnpm checkup`: turning facts about this install into "what to fix".
 *
 * Pure. The CLI gathers the facts (it reads the environment, opens the database
 * read-only, makes a few requests) and this file decides what each one means,
 * so every message and every fix has a test and none needs a network.
 *
 * Each check answers a question a new user actually gets stuck on, in the order
 * they get stuck on it: is it running, is anything arriving, is detection
 * running, is the AI configured, will an alert reach anyone, is it safe to
 * expose. A `fail` is something that stops it working; a `warn` is something
 * that works but will surprise you; `skip` is something not checked and why.
 */

export type Status = "ok" | "warn" | "fail" | "skip";

export interface Check {
  id: string;
  title: string;
  status: Status;
  detail: string;
  /** What to do, when status is warn or fail. */
  fix?: string;
}

export interface Facts {
  now: Date;
  nodeMajor: number;
  envFile: boolean;
  host: string;
  backend: { url: string; reachable: boolean; lastIngestedLogAt: Date | null; error?: string };
  database: { path: string; exists: boolean; error?: string; logs: number; rollups: number; anomalies: number; realIncidents: number };
  ingestKeySet: boolean;
  dashboardPasswordSet: boolean;
  provider: { name: string; keyVariable: string | null; keyPresent: boolean; ollamaUrl: string };
  /** Present only when `--check-llm` made one real request. */
  llmPing: { ok: boolean; ms: number; model: string; error?: string } | null;
  channels: string[]; // configured, excluding the console fallback
  alertMinSeverity: string;
  repo: { kind: "github" | "local" | "none"; target: string; ok: boolean | null; detail: string };
  watchRunning: boolean | null; // null: cannot tell
}

const minutesAgo = (now: Date, then: Date) => Math.round((now.getTime() - then.getTime()) / 60_000);

function age(minutes: number): string {
  if (minutes < 2) return "just now";
  if (minutes < 120) return `${minutes} min ago`;
  if (minutes < 60 * 48) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} d ago`;
}

export function evaluate(f: Facts): Check[] {
  const checks: Check[] = [];
  const add = (c: Check) => checks.push(c);

  add(
    f.nodeMajor >= 24
      ? { id: "node", title: "Node.js", status: "ok", detail: `v${f.nodeMajor}` }
      : {
          id: "node",
          title: "Node.js",
          status: f.nodeMajor >= 20 ? "warn" : "fail",
          detail: `v${f.nodeMajor}, this project is built and tested on 24`,
          fix: "Install Node 24 (or run it with Docker).",
        },
  );

  add(
    f.envFile
      ? { id: "env", title: "Configuration file", status: "ok", detail: ".env found" }
      : {
          id: "env",
          title: "Configuration file",
          status: "warn",
          detail: "no .env, so every setting is at its default",
          fix: "Run `pnpm onboard`, or `cp .env.example .env`.",
        },
  );

  add(
    f.backend.reachable
      ? { id: "backend", title: "Backend", status: "ok", detail: `answering at ${f.backend.url}` }
      : {
          id: "backend",
          title: "Backend",
          status: "fail",
          detail: `nothing answered at ${f.backend.url}${f.backend.error ? ` (${f.backend.error})` : ""}`,
          fix: "Start it: `pnpm backend`, or `docker compose up`.",
        },
  );

  if (!f.database.exists) {
    add({
      id: "database",
      title: "Database",
      status: "fail",
      detail: `no database at ${f.database.path}`,
      fix: "Start the backend; it creates and migrates the database on first run. If you use Docker, the database lives in the container's volume, not here.",
    });
  } else if (f.database.error) {
    add({ id: "database", title: "Database", status: "fail", detail: f.database.error, fix: "Check that DATABASE_URL points at the file the backend is using." });
  } else {
    add({
      id: "database",
      title: "Database",
      status: "ok",
      detail: `${f.database.logs.toLocaleString("en-US")} logs, ${f.database.anomalies} anomalies`,
    });
  }

  // Is anything arriving?
  if (f.backend.reachable) {
    const last = f.backend.lastIngestedLogAt;
    if (last === null) {
      add({
        id: "ingest",
        title: "Logs arriving",
        status: "warn",
        detail: "the backend has received no logs yet",
        fix: "Send one: see the Quickstart (docs/quickstart), or load sample traffic with `pnpm demo`.",
      });
    } else {
      const m = minutesAgo(f.now, last);
      add(
        m <= 30
          ? { id: "ingest", title: "Logs arriving", status: "ok", detail: `latest log ${age(m)}` }
          : {
              id: "ingest",
              title: "Logs arriving",
              status: "warn",
              detail: `latest log ${age(m)}`,
              fix: "Your app has stopped sending, or sends to a different URL or key. Check INGEST_URL and INGEST_API_KEY.",
            },
      );
    }
  } else {
    add({ id: "ingest", title: "Logs arriving", status: "skip", detail: "backend is not running" });
  }

  // Is detection running?
  if (f.database.exists && !f.database.error && f.database.logs > 0) {
    if (f.database.rollups === 0) {
      add({
        id: "detection",
        title: "Detection",
        status: "warn",
        detail: "logs exist but none has been rolled up, so detection has never run",
        fix: "Start the watch loop: `pnpm watch` (or the `watch` container).",
      });
    } else {
      add({
        id: "detection",
        title: "Detection",
        status: "ok",
        detail: f.watchRunning === false ? "has run before; no watch process found on this machine (fine if it runs in Docker)" : "has run",
      });
    }
  } else {
    add({ id: "detection", title: "Detection", status: "skip", detail: "needs logs first" });
  }

  // The AI.
  if (f.provider.name === "stub") {
    add({
      id: "ai",
      title: "AI provider",
      status: "ok",
      detail: "stub (no model is called; judgement is statistical only)",
      fix: "To enable judging, set LLM_PROVIDER and a key, and start watch with --llm.",
    });
  } else if (f.provider.keyVariable && !f.provider.keyPresent) {
    add({
      id: "ai",
      title: "AI provider",
      status: "fail",
      detail: `${f.provider.name} selected but ${f.provider.keyVariable} is not set`,
      fix: `Set ${f.provider.keyVariable} in .env, or use LLM_PROVIDER=stub.`,
    });
  } else if (f.llmPing) {
    add(
      f.llmPing.ok
        ? { id: "ai", title: "AI provider", status: "ok", detail: `${f.provider.name} answered in ${f.llmPing.ms} ms (${f.llmPing.model})` }
        : {
            id: "ai",
            title: "AI provider",
            status: "fail",
            detail: `${f.provider.name} request failed: ${f.llmPing.error ?? "unknown error"}`,
            fix: "Check the key and the model. A 429 is a quota limit; a 404 or 410 means the model is retired or not served to your account. See Troubleshooting.",
          },
    );
  } else {
    add({
      id: "ai",
      title: "AI provider",
      status: "ok",
      detail: `${f.provider.name} configured (not tested)`,
      fix: "Run `pnpm checkup --check-llm` to make one real request and confirm the key works.",
    });
  }

  // Alerts.
  add(
    f.channels.length > 0
      ? { id: "alerts", title: "Alerts", status: "ok", detail: `${f.channels.join(", ")}; pages at ${f.alertMinSeverity} or above` }
      : {
          id: "alerts",
          title: "Alerts",
          status: "warn",
          detail: "no channel configured, so alerts only print in the watch terminal",
          fix: "Set SLACK_WEBHOOK_URL (or Discord, email or a webhook), then run `pnpm alert --test`.",
        },
  );

  // Commit matching.
  if (f.repo.kind === "none") {
    add({ id: "repo", title: "Commit matching", status: "skip", detail: f.repo.detail });
  } else {
    add(
      f.repo.ok === false
        ? { id: "repo", title: "Commit matching", status: "fail", detail: f.repo.detail, fix: "Fix GITHUB_REPO / GITHUB_TOKEN, or point TARGET_REPO_PATH at a git checkout." }
        : { id: "repo", title: "Commit matching", status: f.repo.ok === null ? "skip" : "ok", detail: f.repo.detail },
    );
  }

  // Is it safe to expose?
  const loopback = ["127.0.0.1", "localhost", "::1"].includes(f.host);
  if (loopback) {
    add({ id: "exposure", title: "Exposure", status: "ok", detail: `backend listens on ${f.host} only` });
  } else {
    const missing = [!f.ingestKeySet && "INGEST_API_KEY", !f.dashboardPasswordSet && "DASHBOARD_PASSWORD"].filter(Boolean) as string[];
    add(
      missing.length === 0
        ? { id: "exposure", title: "Exposure", status: "ok", detail: `listens on ${f.host}; ingest key and dashboard password are set` }
        : {
            id: "exposure",
            title: "Exposure",
            status: "fail",
            detail: `listens on ${f.host} without ${missing.join(" and ")}`,
            fix: `Set ${missing.join(" and ")} in .env, and put HTTPS in front.`,
          },
    );
  }

  return checks;
}

export function summarise(checks: readonly Check[]): { failed: number; warned: number } {
  return {
    failed: checks.filter((c) => c.status === "fail").length,
    warned: checks.filter((c) => c.status === "warn").length,
  };
}
