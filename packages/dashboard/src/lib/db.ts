/**
 * The dashboard's database handle — opened READ-ONLY.
 *
 * The dashboard must never write: no button classifies, correlates or re-runs
 * anything (CLAUDE.md). Until this file it shared the backend's read-write
 * connection, so that rule was a convention. Opened `readonly`, SQLite itself
 * refuses any write, so a future page that tried would fail loudly in
 * development rather than quietly spending quota or changing state.
 *
 * It also means the dashboard never migrates the schema: the backend, `pnpm
 * watch` and every CLI do that when they open the file. `fileMustExist` turns
 * "no database yet" into one clear message instead of an empty file that
 * would then have no tables.
 *
 * One connection per server process, kept on globalThis so Next's dev-mode
 * module reloading does not open a new handle on every edit.
 *
 * OPENED ON FIRST QUERY, NOT ON IMPORT
 * `next build` evaluates page modules to collect their configuration. With
 * the connection opened at import, a build on a machine with no database (a
 * fresh clone, a CI runner) failed with "No database at …", although every
 * page is dynamic and none reads data at build time. CI passed for a while
 * only because an earlier step happened to leave a database behind. `db` is
 * therefore a proxy that opens the connection the first time anything is
 * called on it.
 */

import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { LATEST_VERSION } from "@obs/backend/src/db/migrate";
import * as schema from "@obs/backend/src/db/schema";
import type { Db } from "@obs/backend/src/db/types";

/**
 * The same file the backend opens, resolved WITHOUT importing `backend/src/env`
 * (or `db/path`, which imports it): env.ts validates the whole backend config
 * and exits the process on any invalid variable, and the dashboard (and the MCP
 * server, which reuses this file) needs one value. `import-graph.test.ts` keeps it out. Same rules as env.ts: the
 * process environment wins, then `.env` at the repo root, then the default;
 * relative paths resolve against the repo root, not cwd.
 */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

function readDatabaseUrl(): string {
  const fromProcess = process.env.DATABASE_URL?.trim();
  if (fromProcess) return fromProcess;
  try {
    const fromFile = parseEnv(readFileSync(resolve(REPO_ROOT, ".env"), "utf8")).DATABASE_URL?.trim();
    if (fromFile) return fromFile;
  } catch {
    // No .env: the default applies.
  }
  return "file:./data/dev.db";
}

function resolveDatabasePath(): string {
  const raw = readDatabaseUrl().replace(/^file:/, "");
  return isAbsolute(raw) ? raw : resolve(REPO_ROOT, raw);
}

/** The file is not there yet, or predates this version: the backend has not (re)started. Pages treat this as a first-run state, not a failure. */
export class NoDatabaseError extends Error {}

const globalForDb = globalThis as unknown as { obsDashboardDb?: Db };

function open(): Db {
  const databasePath = resolveDatabasePath();
  let sqlite: Database.Database;
  try {
    sqlite = new Database(databasePath, { readonly: true, fileMustExist: true });
  } catch (error) {
    throw new NoDatabaseError(
      `No database at ${databasePath}. Start the backend (\`pnpm backend\`) or run any pnpm command ` +
        "once to create it, or point DATABASE_URL at an existing one.",
      { cause: error },
    );
  }
  // Read-only, so it cannot migrate: a file from before an upgrade would fail
  // every query on a missing column. The backend upgrades it on its next open.
  const version = sqlite.pragma("user_version", { simple: true }) as number;
  if (version < LATEST_VERSION) {
    sqlite.close();
    throw new NoDatabaseError(
      `The database at ${databasePath} is at schema version ${version}; this dashboard needs ${LATEST_VERSION}. ` +
        "Run `pnpm backend` (or any backend command) once to upgrade it.",
    );
  }
  sqlite.pragma("busy_timeout = 5000");
  return drizzle(sqlite, { schema });
}

function connection(): Db {
  return globalForDb.obsDashboardDb ?? (globalForDb.obsDashboardDb = open());
}

export const db: Db = new Proxy({} as Db, {
  get(_target, property) {
    const target = connection();
    const value: unknown = Reflect.get(target, property, target);
    return typeof value === "function" ? value.bind(target) : value;
  },
});
