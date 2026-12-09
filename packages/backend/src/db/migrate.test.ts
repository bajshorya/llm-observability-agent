/**
 * Migrations against in-memory databases. No file, no fixture: the point is
 * that a database built from `migrations` alone matches `schema.ts`, which is
 * what catches a column added to the schema without a migration.
 */

import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { LATEST_VERSION, TENANT_TABLES, migrate, missingColumns, migrations, type Migration } from "./migrate";
import * as schema from "./schema";

const TABLES = [
  schema.logs,
  schema.metricsRollup,
  schema.anomalies,
  schema.correlations,
  schema.hypotheses,
  schema.llmCalls,
  schema.alerts,
  schema.rollupState,
  schema.deploys,
];

const version = (db: Database.Database) => db.pragma("user_version", { simple: true });

describe("migrate", () => {
  it("builds an empty database into exactly what schema.ts declares", () => {
    const db = new Database(":memory:");
    const result = migrate(db);
    expect(result.from).toBe(0);
    expect(result.to).toBe(LATEST_VERSION);
    expect(missingColumns(db, TABLES)).toEqual([]);
  });

  it("is a no-op the second time", () => {
    const db = new Database(":memory:");
    migrate(db);
    expect(migrate(db).applied).toEqual([]);
    expect(version(db)).toBe(LATEST_VERSION);
  });

  it("adopts a database made by db:push (tables present, user_version 0) without error", () => {
    const db = new Database(":memory:");
    migrate(db);
    db.prepare("INSERT INTO anomalies (id, detected_at, window_start, window_end, service, triggers, created_at) VALUES ('a', 1, 1, 2, 's', '[]', 1)").run();
    db.pragma("user_version = 0");

    expect(() => migrate(db)).not.toThrow();
    expect(version(db)).toBe(LATEST_VERSION);
    expect(db.prepare("SELECT count(*) AS n FROM anomalies").get()).toEqual({ n: 1 });
  });

  it("re-adopts a tenant database at user_version 0 when two projects share a bucket and a deploy", () => {
    const db = new Database(":memory:");
    migrate(db);
    const rollup = db.prepare("INSERT INTO metrics_rollup (id, project_id, bucket_start, service) VALUES (?, ?, 0, 'api')");
    rollup.run("a", 1);
    rollup.run("b", 2);
    const deploy = db.prepare("INSERT INTO deploys (id, project_id, service, sha, environment, deployed_at, created_at) VALUES (?, ?, 'api', 'abc', 'prod', 1, 1)");
    deploy.run("a", 1);
    deploy.run("b", 2);
    db.pragma("user_version = 0"); // what a .dump restore gives

    expect(() => migrate(db)).not.toThrow();
    expect(version(db)).toBe(LATEST_VERSION);
    expect(db.prepare("SELECT count(*) AS n FROM metrics_rollup").get()).toEqual({ n: 2 });
  });

  it("adds a column an older pushed database lacks", () => {
    const db = new Database(":memory:");
    db.exec(`CREATE TABLE hypotheses (
      id text PRIMARY KEY NOT NULL, anomaly_id text NOT NULL, root_cause text NOT NULL,
      suggested_fix text NOT NULL, confidence real NOT NULL,
      applied integer DEFAULT false NOT NULL, created_at integer NOT NULL)`);
    migrate(db);
    expect(missingColumns(db, [schema.hypotheses])).toEqual([]);
  });

  it("reports columns that are missing, by table", () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE alerts (id text PRIMARY KEY)");
    expect(missingColumns(db, [schema.alerts])).toContain("alerts.anomaly_id");
  });

  it("rolls back every pending migration if one fails", () => {
    const db = new Database(":memory:");
    const broken: Migration[] = [
      ...migrations,
      { version: LATEST_VERSION + 1, name: "ok", up: (d) => d.exec("CREATE TABLE extra (x integer)") },
      { version: LATEST_VERSION + 2, name: "boom", up: (d) => d.exec("NOT SQL") },
    ];
    expect(() => migrate(db, broken)).toThrow();
    expect(version(db)).toBe(0);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'extra'").get()).toBeUndefined();
  });

  it("moves an existing version-4 database into project 1, with project-led indexes", () => {
    const db = new Database(":memory:");
    migrate(db, migrations.filter((m) => m.version <= 4));
    db.prepare("INSERT INTO logs (id, timestamp, service, level, message, metadata) VALUES ('l', 1, 'api', 'info', 'm', '{}')").run();
    db.prepare("INSERT INTO metrics_rollup (id, bucket_start, service) VALUES ('r', 0, 'api')").run();
    db.prepare("INSERT INTO deploys (id, service, sha, environment, deployed_at, created_at) VALUES ('d', 'api', 'abc', 'prod', 1, 1)").run();

    expect(migrate(db).applied).toEqual(["5_projects"]);
    expect(missingColumns(db, TABLES)).toEqual([]);
    for (const table of TENANT_TABLES) {
      expect(db.prepare(`SELECT count(*) AS n FROM ${table} WHERE project_id <> 1`).get()).toEqual({ n: 0 });
    }
    expect(db.prepare("SELECT project_id FROM logs").get()).toEqual({ project_id: 1 });

    const indexes = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[]).map((r) => r.name);
    expect(indexes).not.toContain("logs_service_timestamp_idx");
    expect(indexes).not.toContain("metrics_rollup_bucket_idx");
    expect(indexes).not.toContain("deploys_identity_idx");
    expect(indexes).toContain("logs_project_service_ts_idx");
    expect(indexes).toContain("metrics_rollup_project_bucket_idx");
  });

  it("lets two projects share a service name, but not one project twice", () => {
    const db = new Database(":memory:");
    migrate(db);
    const rollup = db.prepare("INSERT INTO metrics_rollup (id, project_id, bucket_start, service) VALUES (?, ?, 0, 'api')");
    rollup.run("a", 1);
    expect(() => rollup.run("b", 2)).not.toThrow();
    expect(() => rollup.run("c", 2)).toThrow(/UNIQUE/);

    const deploy = db.prepare("INSERT INTO deploys (id, project_id, service, sha, environment, deployed_at, created_at) VALUES (?, ?, 'api', 'abc', 'prod', 1, 1)");
    deploy.run("a", 1);
    expect(() => deploy.run("b", 2)).not.toThrow();
    expect(() => deploy.run("c", 2)).toThrow(/UNIQUE/);
  });

  it("keeps versions strictly increasing", () => {
    const versions = migrations.map((m) => m.version);
    expect(versions).toEqual([...versions].sort((a, b) => a - b));
    expect(new Set(versions).size).toBe(versions.length);
  });
});
