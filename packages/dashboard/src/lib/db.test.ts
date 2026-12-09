/**
 * The read-only handle cannot migrate, so a database from before an upgrade
 * must surface as the first-run state, not as "no such column" on every page.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, expect, it } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "obs-dash-db-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it("refuses a database older than the schema, as a NoDatabaseError", async () => {
  const path = join(dir, "old.db");
  const old = new Database(path);
  old.pragma("user_version = 4");
  old.close();
  process.env["DATABASE_URL"] = `file:${path}`;

  const { db, NoDatabaseError } = await import("./db");
  // Any use of the lazy handle opens it.
  expect(() => db.select()).toThrow(NoDatabaseError);
  expect(() => db.select()).toThrow(/schema version 4.*pnpm backend/);
});
