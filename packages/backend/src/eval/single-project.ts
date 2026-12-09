/**
 * A golden case must come from a single-project database.
 *
 * Captures render "the newest anomaly" and the evidence around it without a
 * project scope, exactly as they always have. On a database holding two
 * projects, "newest" could belong to either and nothing in the packet would
 * say which, so the capture refuses instead of guessing. Self-host databases
 * (project 1 only) and the scratch databases `capture-cases.sh` builds pass.
 *
 * The decision is pure; the one query takes the handle as a parameter, so this
 * module never opens a database on import.
 */
import { sql } from "drizzle-orm";
import type { Db } from "../db/types";

/** Why these project ids cannot back a golden case, or null when they can. */
export function multiProjectError(projectIds: readonly number[]): string | null {
  const distinct = [...new Set(projectIds)].sort((a, b) => a - b);
  if (distinct.length <= 1) return null;
  return (
    `Refusing to capture: this database holds ${distinct.length} projects (${distinct.join(", ")}) ` +
    `across logs and anomalies. A golden case must come from a single-project database; ` +
    `capture from a scratch database instead.`
  );
}

/** Throws when the database holds logs or anomalies from more than one project. */
export function assertSingleProject(db: Db): void {
  // instance-wide: the point is to see every project in the database.
  const rows = db.all<{ projectId: number }>(
    sql`SELECT project_id AS projectId FROM logs UNION SELECT project_id FROM anomalies`,
  );
  const error = multiProjectError(rows.map((row) => row.projectId));
  if (error) throw new Error(error);
}
