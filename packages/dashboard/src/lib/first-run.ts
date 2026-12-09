/**
 * What a new user sees before there is anything to show. Pure: no database,
 * clock or environment, so the tests need no fixtures.
 *
 * The page picks one of three states (no database, no logs, logs but no
 * anomalies); this file holds the parts of them that are worth testing: the
 * snippets people paste, and how "is this service alive" is worded.
 */

export type IngestHealth = "receiving" | "quiet" | "stale";

/** A service logging in the last two minutes is receiving; under half an hour is quiet. */
export function ingestHealth(lastLogAt: Date, now: Date): IngestHealth {
  const minutes = (now.getTime() - lastLogAt.getTime()) / 60_000;
  if (minutes <= 2) return "receiving";
  return minutes <= 30 ? "quiet" : "stale";
}

export interface SendSnippets {
  curl: string;
  otlp: string;
  node: string;
  python: string;
}

/**
 * Copy-paste snippets for the three ways in. The key is only ever shown as a
 * placeholder: the page may know that INGEST_API_KEY is set, never its value.
 */
export function sendSnippets(options: { now: Date; hasKey: boolean; backendUrl?: string }): SendSnippets {
  const base = (options.backendUrl ?? "http://localhost:4000").replace(/\/+$/, "");
  const auth = options.hasKey ? `\n  -H 'authorization: Bearer <INGEST_API_KEY>' \\` : "";

  const curl = `curl -X POST ${base}/ingest \\
  -H 'content-type: application/json' \\${auth}
  -d '{"entries":[{"timestamp":"${options.now.toISOString()}","service":"my-app","level":"error","message":"payment failed for order 42"}]}'`;

  const otlp = `OTEL_SERVICE_NAME=my-app
OTEL_EXPORTER_OTLP_LOGS_PROTOCOL=http/json
OTEL_EXPORTER_OTLP_LOGS_ENDPOINT=${base}/v1/logs${
    options.hasKey ? "\nOTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer <INGEST_API_KEY>" : ""
  }`;

  const node = `import { createObsClient } from "@obs/client";

const obs = createObsClient({
  url: "${base}/ingest",
  service: "my-app",${options.hasKey ? "\n  apiKey: process.env.INGEST_API_KEY," : ""}
});
obs.error("payment failed", { endpoint: "/checkout", statusCode: 502 });
// pino: pino({}, obsPinoStream(obs))   winston: new ObsWinstonTransport(obs)`;

  const python = `from obs_client import ObsClient, ObsLogHandler
import logging${options.hasKey ? "\nimport os" : ""}

obs = ObsClient("${base}/ingest", service="my-app"${options.hasKey ? ', api_key=os.environ["INGEST_API_KEY"]' : ""})
logging.getLogger().addHandler(ObsLogHandler(obs))   # info and above, with tracebacks`;

  return { curl, otlp, node, python };
}
