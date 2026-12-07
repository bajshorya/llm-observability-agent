import Link from "next/link";
import { Callout, Code, DocPage, docMetadata } from "../doc-page";

export const metadata = docMetadata("sending-logs");

export default function SendingLogs() {
  return (
    <DocPage slug="sending-logs">
      <p>
        Every integration ends up calling this one endpoint. If you can make an HTTP request, you can send
        logs, from any language.
      </p>

      <h2 id="request">The request</h2>
      <Code>{String.raw`POST /ingest
Content-Type: application/json
Authorization: Bearer <INGEST_API_KEY>      # only when a key is set`}</Code>
      <Code title="body">{`{
  "entries": [
    {
      "timestamp": "2026-12-08T10:15:02Z",
      "service": "orders-api",
      "level": "error",
      "message": "TypeError: Cannot read properties of null (reading 'toFixed')",
      "metadata": { "endpoint": "/orders", "statusCode": 500, "latencyMs": 12 }
    }
  ]
}`}</Code>
      <p>A batch holds 1 to 1,000 entries. The whole request body is limited to 16 MB.</p>

      <h2 id="fields">The fields</h2>
      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>Field</th><th>Required</th><th>Rules</th></tr>
          </thead>
          <tbody>
            <tr><td><code>timestamp</code></td><td>yes</td><td>An ISO-8601 string, or epoch <strong>milliseconds</strong>. Not before the year 2000 (that usually means seconds were sent as milliseconds), and not more than 5 minutes in the future. Old timestamps are accepted, so you can backfill.</td></tr>
            <tr><td><code>service</code></td><td>yes</td><td>1 to 64 characters: letters, digits, <code>.</code>, <code>-</code> and <code>_</code>, starting with a letter or digit. This is how logs are grouped, so use one name per deployable service.</td></tr>
            <tr><td><code>level</code></td><td>yes</td><td>One of <code>info</code>, <code>warn</code>, <code>error</code>, <code>fatal</code>. There is no debug level: an entry with any other value is refused.</td></tr>
            <tr><td><code>message</code></td><td>yes</td><td>1 to 4,096 characters. Invisible and direction-changing characters are stripped on the way in; a message that is empty after stripping is refused.</td></tr>
            <tr><td><code>metadata</code></td><td>no</td><td>A JSON object of at most 16 KB when serialised. Any keys are allowed; the ones below are understood.</td></tr>
          </tbody>
        </table>
      </div>

      <h3 id="metadata">Metadata worth sending</h3>
      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>Key</th><th>Type</th><th>Used for</th></tr>
          </thead>
          <tbody>
            <tr><td><code>endpoint</code></td><td>string, up to 256</td><td>The per-endpoint breakdown on an incident. Send the route (<code>/orders/:id</code>), not the raw path with ids in it.</td></tr>
            <tr><td><code>statusCode</code></td><td>integer, 100 to 599</td><td>Request and error counts per minute.</td></tr>
            <tr><td><code>latencyMs</code></td><td>number, 0 to 600,000</td><td>The latency detector and the latency charts.</td></tr>
            <tr><td><code>method</code>, <code>requestId</code></td><td>string</td><td>Shown with the incident.</td></tr>
            <tr><td><code>errorType</code>, <code>stack</code></td><td>string (stack up to 8,192)</td><td>Shown with the incident, so the model and you can read the failure.</td></tr>
          </tbody>
        </table>
      </div>
      <p>
        You can send only <code>message</code> and <code>level</code> and still get error-rate and new-error
        detection. The metadata makes the latency detector and the per-endpoint views possible.
      </p>

      <h2 id="responses">What comes back</h2>
      <p>
        Each entry is checked on its own, so one malformed line never costs you the other 499 in the batch.
      </p>
      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>Status</th><th>Meaning</th></tr>
          </thead>
          <tbody>
            <tr><td><code>202</code></td><td>Everything was stored.</td></tr>
            <tr><td><code>207</code></td><td>Some entries were stored and some refused. The body lists the first 20 refusals by position.</td></tr>
            <tr><td><code>400</code></td><td>Nothing was stored: either the request itself is malformed, or every entry was refused. The body still says why.</td></tr>
            <tr><td><code>401</code></td><td>An ingest key is required and the header is missing or wrong.</td></tr>
            <tr><td><code>413</code></td><td>The request body is over 16 MB.</td></tr>
          </tbody>
        </table>
      </div>
      <Code title="a 207 reply">{`{
  "accepted": 1,
  "rejected": 1,
  "errors": [
    { "index": 1, "reason": "service: must be letters, digits, '.', '-' or '_', starting with a letter or digit" }
  ]
}`}</Code>
      <p>
        Treat <code>207</code> as success with a warning to log, and <code>400</code> as a bug in what you are
        sending. Do not retry a <code>400</code>: the same request will be refused again. Retry{" "}
        <code>5xx</code> and network errors with backoff.
      </p>

      <h2 id="auth">Authentication</h2>
      <p>
        Ingest is open until you set <code>INGEST_API_KEY</code> in <code>.env</code>. After that, every request
        needs <code>Authorization: Bearer &lt;key&gt;</code>, and the check happens before the body is read. Generate
        one with <code>openssl rand -hex 32</code>. There is one key per deployment: it does not stop a service
        that holds it from writing under another service&apos;s name.
      </p>
      <Callout kind="warn">
        <p>
          An open ingest is also an open way into the AI&apos;s prompts, because the model reads log lines. Set a
          key before the port is reachable from anywhere but your own machine.
        </p>
      </Callout>

      <h2 id="idempotency">Retrying safely</h2>
      <p>
        Send an <code>Idempotency-Key</code> header with a unique value per batch, and reuse it when you retry
        that batch. A replay returns the original response and stores nothing twice, so a retry after a lost
        reply cannot inflate your error counts. The server remembers 10,000 keys for 10 minutes, in memory, so a
        restart forgets them. The Node client does this for you.
      </p>

      <h2 id="health">Health check</h2>
      <Code>{`GET /health
{"status":"ok","lastIngestedLogAt":"2026-12-08T10:15:02.000Z"}`}</Code>
      <p>
        It needs no key and reveals no paths or settings. It answers <code>503</code> if the database cannot be
        reached. <code>lastIngestedLogAt</code> is the quickest way to see whether a sender has stalled.
      </p>

      <p>
        Next: <Link href="/docs/integrations">Integrations</Link> wrap this endpoint for OpenTelemetry, Node,
        pino and winston.
      </p>
    </DocPage>
  );
}
