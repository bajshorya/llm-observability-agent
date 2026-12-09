/**
 * evidence.ts with two projects sharing one database AND one service name.
 *
 * Runs on an in-memory database built by the real migrations, with the handle
 * passed in exactly as the dashboard will pass its read-only one. The check is
 * that project 2's rows, which overlap project 1's window and service, change
 * nothing in project 1's packet, and that one project cannot render another's.
 */

import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { describe, expect, it } from "vitest";
import { projectScope } from "@obs/shared";
import { migrate } from "../db/migrate";
import * as schema from "../db/schema";
import { renderContextForAnomaly } from "./evidence";

const T0 = new Date("2026-01-01T00:00:00Z").getTime();
const minute = (n: number) => new Date(T0 + n * 60_000);

function setup() {
  const sqlite = new Database(":memory:");
  migrate(sqlite);
  const db = drizzle(sqlite, { schema });

  const seed = (projectId: number, message: string, requests: number) => {
    for (let m = 0; m < 5; m++) {
      db.insert(schema.logs)
        .values([
          { projectId, timestamp: minute(m), service: "orders-api", level: "error", message, errorSignature: message, metadata: { endpoint: "/orders", statusCode: 500 } },
          { projectId, timestamp: minute(m), service: "orders-api", level: "info", message: "GET /orders 200", errorSignature: null, metadata: { endpoint: "/orders", statusCode: 200 } },
        ])
        .run();
      db.insert(schema.metricsRollup)
        .values({ projectId, bucketStart: minute(m), service: "orders-api", endpoint: "", requestCount: requests, errorCount: 1, p50Ms: 10, p95Ms: 20, p99Ms: 30 })
        .run();
    }
    const [row] = db
      .insert(schema.anomalies)
      .values({ projectId, service: "orders-api", windowStart: minute(0), windowEnd: minute(5), detectedAt: minute(5), triggers: [] })
      .returning({ id: schema.anomalies.id })
      .all();
    return row!.id;
  };

  return { db, seed };
}

describe("evidence across projects", () => {
  it("reads only the anomaly's own project, even with the same service name", async () => {
    const alone = setup();
    const aloneId = alone.seed(1, "null price", 2);
    const before = await renderContextForAnomaly(alone.db, projectScope(1), aloneId);

    const shared = setup();
    const id1 = shared.seed(1, "null price", 2);
    const id2 = shared.seed(2, "tenant two secret", 900);
    const after = await renderContextForAnomaly(shared.db, projectScope(1), id1);
    const other = await renderContextForAnomaly(shared.db, projectScope(2), id2);

    expect(after?.context).toBe(before?.context);
    expect(after?.context).not.toContain("tenant two");
    expect(other?.context).toContain("tenant two secret");
    expect(other?.context).not.toContain("null price");
  });

  it("returns null for another project's anomaly, as for a missing one", async () => {
    const { db, seed } = setup();
    const id1 = seed(1, "null price", 2);
    expect(await renderContextForAnomaly(db, projectScope(2), id1)).toBeNull();
    expect(await renderContextForAnomaly(db, projectScope(1), "no-such-id")).toBeNull();
  });
});
