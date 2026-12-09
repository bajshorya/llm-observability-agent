/**
 * Tenancy benchmark: how storage, rollup and detection scale with the number
 * of services (and, after tenancy lands, projects) on one SQLite file.
 *
 * WHY IT EXISTS
 * The hosted plan puts many users' services in one database, and one worker
 * judges all of them every 30 s. The only measured figure so far is 0.45 s of
 * detection at 20 services. This builds a synthetic scratch database of any
 * size and times the parts a tick spends: the store (ingest without HTTP), the
 * rollup, and two detection passes (the first creates anomalies, the second is
 * the steady state every later tick sees).
 *
 * PROJECTS
 * `--projects n` spreads the services round-robin over projects 1..n. With
 * n > 1 every project gets the SAME service names (svc-0000, svc-0001, ...), so
 * the bench also exercises same-named services in different projects: they
 * must roll up and be judged as separate series. One error burst is planted
 * in svc-0000 of project 1 only.
 *
 * It always writes to a scratch file (never DATABASE_URL from .env) and
 * deletes it afterwards unless --keep is given.
 *
 *   pnpm --filter @obs/backend bench:tenancy --services 100 --projects 4 --minutes 120 --rate 30
 */

import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    services: { type: "string", default: "20" },
    projects: { type: "string", default: "1" },
    minutes: { type: "string", default: "120" },
    rate: { type: "string", default: "30" },
    keep: { type: "boolean", default: false },
  },
});

const services = Number(values.services);
const projects = Number(values.projects);
const minutes = Number(values.minutes);
const rate = Number(values.rate);
for (const [name, value] of Object.entries({ services, projects, minutes, rate })) {
  if (!Number.isInteger(value) || value < 1) throw new Error(`--${name} must be a positive integer`);
}

// Must be set before anything imports db/client, which opens the file at import.
const dir = mkdtempSync(join(tmpdir(), "bench-tenancy-"));
const file = join(dir, "bench.db");
process.env.DATABASE_URL = `file:${file}`;
process.env.DEPLOY_MODE = "self-host";
// On "exit", so a run that crashes part-way does not leave its scratch database behind.
process.on("exit", () => {
  if (!values.keep) rmSync(dir, { recursive: true, force: true });
});

const { normalizeErrorSignature } = await import("@obs/shared");
const { db } = await import("../db/client");
const { logs } = await import("../db/schema");
const { runRollup } = await import("../detection/rollup");
const { runDetection } = await import("../detection/engine");

const MINUTE = 60_000;
const ENDPOINTS = ["/orders", "/checkout", "/cart", "/search", "/health"];
const CHUNK = 250; // the ingest route's chunk size

const timed = async <T>(work: () => Promise<T>): Promise<[T, number]> => {
  const start = performance.now();
  const result = await work();
  return [result, performance.now() - start];
};

// Data ends one minute ago, so silence detection sees live services.
const end = Math.floor(Date.now() / MINUTE) * MINUTE - MINUTE;
const start = end - minutes * MINUTE;

type Row = typeof logs.$inferInsert;
let total = 0;
let storeMs = 0;

for (let s = 0; s < services; s += 1) {
  // Round-robin: service s goes to project (s mod n) + 1, named by its index within that project.
  const projectId = (s % projects) + 1;
  const local = Math.floor(s / projects);
  const service = `svc-${String(local).padStart(4, "0")}`;
  const rows: Row[] = [];
  for (let m = 0; m < minutes; m += 1) {
    const minuteStart = start + m * MINUTE;
    // Service 0 gets a fresh error burst in the last 3 minutes, so detection has real work.
    const burst = s === 0 && m >= minutes - 3; // svc-0000 of project 1 only
    for (let i = 0; i < rate; i += 1) {
      const error = burst ? i % 2 === 0 : (m * rate + i) % 50 === 0;
      const message = error ? `payment provider timeout after ${1000 + i} ms on order ${m * rate + i}` : `request served`;
      rows.push({
        projectId,
        timestamp: new Date(minuteStart + Math.floor((i * MINUTE) / rate)),
        service,
        level: error ? "error" : "info",
        message,
        errorSignature: error ? normalizeErrorSignature(message) : null,
        metadata: {
          endpoint: ENDPOINTS[i % ENDPOINTS.length],
          method: "GET",
          statusCode: error ? 502 : 200,
          latencyMs: 40 + ((i * 37) % 120),
          requestId: `req-${s}-${m}-${i}`,
        },
      });
    }
  }
  const [, ms] = await timed(async () => {
    for (let i = 0; i < rows.length; i += CHUNK) await db.insert(logs).values(rows.slice(i, i + CHUNK));
  });
  storeMs += ms;
  total += rows.length;
}

const [, rollupMs] = await timed(() => runRollup());
const [first, firstMs] = await timed(() => runDetection());
const [, steadyMs] = await timed(() => runDetection());

const sqlite = db.$client;
sqlite.pragma("wal_checkpoint(TRUNCATE)");
const bytes = statSync(file).size;
const rollupRows = (sqlite.prepare("SELECT count(*) AS n FROM metrics_rollup").get() as { n: number }).n;
const anomalies = (sqlite.prepare("SELECT count(*) AS n FROM anomalies").get() as { n: number }).n;
// Same-named services must stay separate series: one per (project, service), never merged.
const series = (sqlite.prepare("SELECT count(DISTINCT project_id || ':' || service) AS n FROM metrics_rollup").get() as { n: number }).n;
sqlite.close();

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
console.log(`services ${services} | projects ${projects} | minutes ${minutes} | ${rate} lines/min/service`);
console.log(`lines            ${fmt(total)}`);
console.log(`store            ${fmt(storeMs)} ms  (${fmt(total / (storeMs / 1000))} lines/s, no HTTP)`);
console.log(`rollup           ${fmt(rollupMs)} ms  (${fmt(rollupRows)} rollup rows, ${series} series)`);
console.log(`detection, first ${fmt(firstMs)} ms  (${first.services.length} services judged, ${anomalies} anomalies)`);
console.log(`detection, tick  ${fmt(steadyMs)} ms`);
console.log(`database         ${fmt(bytes / 1024 / 1024)} MB  (${fmt(bytes / total)} B/line incl. rollups and indexes)`);

if (values.keep) console.log(`kept at ${file}`);
