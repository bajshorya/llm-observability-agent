import Link from "next/link";
import { Callout, Code, DocPage, docMetadata } from "../doc-page";

export const metadata = docMetadata("integrations");

// Built from plain strings: a GitHub Actions expression is "$" followed by "{{", which a
// template literal would try to interpolate.
const DOLLAR = "$";
const DEPLOY_STEP = [
  "- name: Record the deploy",
  "  run: |",
  '    curl -fsS -X POST "$OBS_URL/deploys" \\',
  `      -H "Authorization: Bearer ${DOLLAR}{{ secrets.OBS_INGEST_KEY }}" \\`,
  '      -H "Content-Type: application/json" \\',
  '      -d "{\\"service\\":\\"orders-api\\",\\"sha\\":\\"$GITHUB_SHA\\"}"',
].join("\n");

export default function Integrations() {
  return (
    <DocPage slug="integrations">
      <p>
        Pick the one that costs you the least. They all end at the{" "}
        <Link href="/docs/sending-logs">log API</Link>, so they behave the same once the log arrives.
      </p>

      <h2 id="opentelemetry">OpenTelemetry (no code change)</h2>
      <p>
        If a service already exports OpenTelemetry logs, point its OTLP/HTTP <strong>JSON</strong> exporter at
        the backend:
      </p>
      <Code title="environment of your service">{`OTEL_SERVICE_NAME=orders-api
OTEL_EXPORTER_OTLP_LOGS_PROTOCOL=http/json
OTEL_EXPORTER_OTLP_LOGS_ENDPOINT=http://localhost:4000/v1/logs
OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer <INGEST_API_KEY>"   # only when a key is set`}</Code>
      <p>How it is mapped:</p>
      <ul>
        <li><code>service.name</code> becomes the service.</li>
        <li>
          <code>severityNumber</code> becomes the level: 13 to 16 is <code>warn</code>, 17 to 20 is{" "}
          <code>error</code>, 21 and above is <code>fatal</code>, and everything else is <code>info</code>.
        </li>
        <li>The log body becomes the message.</li>
      </ul>
      <p>
        Entries go through the same validation and key check as <code>/ingest</code>, and the reply is OTLP&apos;s
        own: <code>{"{}"}</code> on success, or <code>partialSuccess</code> with a rejected count.
      </p>
      <Callout>
        <p>
          Limits: JSON only (protobuf is answered with <code>415</code>), no gzip request bodies, and no
          idempotency cache, because exporters do not send an <code>Idempotency-Key</code>.
        </p>
      </Callout>

      <h2 id="node">The Node client</h2>
      <p>
        <code>@obs/client</code> batches, retries and never throws into your code. It validates each entry with
        the same schema the server uses, drops the oldest entries if its queue fills, retries 5xx, 429 and
        network errors with backoff, and never keeps your process alive just to flush.
      </p>
      <Code title="server.ts">{`import { createObsClient, obsMiddleware } from "@obs/client";

const obs = createObsClient({
  url: "http://localhost:4000/ingest",
  service: "orders-api",
  apiKey: process.env.INGEST_API_KEY,      // when the backend requires one
});

app.use(obsMiddleware(obs));                // one line per request: method, route, status, latency
obs.error("Payment declined", { endpoint: "/checkout", statusCode: 502 });
process.on("SIGTERM", () => obs.close());   // flush what is queued on shutdown`}</Code>
      <p>
        The middleware templates raw paths (<code>/orders/12778</code> becomes <code>/orders/:id</code>) so that
        per-endpoint numbers do not explode into one row per id.
      </p>
      <Callout kind="warn">
        <p>
          <strong>Not on npm yet.</strong> Until it is published, use it from this repository&apos;s{" "}
          <code>packages/client</code>, or send with OpenTelemetry or plain HTTP. There is also no disk spool:
          entries queued when a process dies are lost, and <code>obs.close()</code> on shutdown covers the common
          case.
        </p>
      </Callout>

      <h2 id="pino">pino</h2>
      <p>Add a destination and keep your logging calls as they are:</p>
      <Code>{`import pino from "pino";
import { createObsClient, obsPinoStream } from "@obs/client";

const obs = createObsClient({ url: "http://localhost:4000/ingest", service: "orders-api", apiKey: process.env.INGEST_API_KEY });
const logger = pino({}, pino.multistream([{ stream: process.stdout }, { stream: obsPinoStream(obs) }]));`}</Code>

      <h2 id="winston">winston</h2>
      <Code>{`import winston from "winston";
import { createObsClient, ObsWinstonTransport } from "@obs/client";

const obs = createObsClient({ url: "http://localhost:4000/ingest", service: "orders-api", apiKey: process.env.INGEST_API_KEY });
const logger = winston.createLogger({
  transports: [new winston.transports.Console(), new ObsWinstonTransport(obs)],
});`}</Code>
      <p>
        Neither adapter depends on the library it adapts. Both send info, warn, error and fatal (winston&apos;s{" "}
        <code>crit</code>, <code>alert</code> and <code>emerg</code> map to fatal). Debug, trace, verbose and silly
        are <strong>not</strong> sent: that volume would swamp the per-minute statistics. An <code>Error</code>{" "}
        becomes the message plus <code>errorType</code> and <code>stack</code>, and every other field becomes
        metadata. Call <code>obs.close()</code> on shutdown.
      </p>

      <h2 id="python">Python</h2>
      <p>
        <code>packages/client-python</code> is a standard-library-only client (Python 3.8+) with the same rules
        as the Node one: it never raises into your code, batches and retries with an idempotency key, and drops
        the oldest entries if its queue fills. If you already use <code>logging</code>, add one handler:
      </p>
      <Code title="app.py">{`import logging, os
from obs_client import ObsClient, ObsLogHandler

obs = ObsClient("http://localhost:4000/ingest", service="orders-api",
                api_key=os.environ.get("INGEST_API_KEY"))
logging.getLogger().addHandler(ObsLogHandler(obs))   # info and above; exceptions carry their traceback

logging.getLogger("checkout").error("Payment declined")
obs.request("POST", "/checkout", 502, 183.0)          # or one line per HTTP request, by hand`}</Code>
      <Callout kind="warn">
        <p>
          <strong>Not on PyPI yet.</strong> Add <code>packages/client-python</code> to your path, or copy the{" "}
          <code>obs_client</code> folder. Like the Node client it has no disk spool, so call{" "}
          <code>obs.close()</code> on shutdown (it also runs at interpreter exit).
        </p>
      </Callout>

      <h2 id="deploys">Deploy markers</h2>
      <p>One step at the end of a deploy job records which commit went live:</p>
      <Code title=".github/workflows/deploy.yml">{DEPLOY_STEP}</Code>
      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>Field</th><th>Required</th><th>Notes</th></tr>
          </thead>
          <tbody>
            <tr><td><code>service</code></td><td>yes</td><td>Same rules as the log API.</td></tr>
            <tr><td><code>sha</code></td><td>yes</td><td>7 to 40 hex characters; stored lowercase.</td></tr>
            <tr><td><code>environment</code></td><td>no</td><td>Defaults to <code>production</code>.</td></tr>
            <tr><td><code>deployedAt</code></td><td>no</td><td>ISO-8601 or epoch milliseconds; defaults to now.</td></tr>
          </tbody>
        </table>
      </div>
      <p>
        Posting the same service, sha and environment twice stores one row (<code>201</code>, then{" "}
        <code>200</code> with <code>duplicate: true</code>), so a retried job is harmless. The endpoint takes the
        same ingest key as <code>/ingest</code>.
      </p>
      <Callout>
        <p>
          <strong>Stored, not yet used.</strong> Deploy markers are recorded and kept, but no AI prompt reads them
          yet. The evidence format is pinned by the test cases, and changing it means re-capturing and
          re-measuring every one of them. See <Link href="/docs/commits">Commits and deploys</Link>.
        </p>
      </Callout>
    </DocPage>
  );
}
