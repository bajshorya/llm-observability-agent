import Link from "next/link";
import { Callout, Code, DocPage, docMetadata } from "../doc-page";

export const metadata = docMetadata("alerts");

export default function Alerts() {
  return (
    <DocPage slug="alerts">
      <p>
        Alerts are the point of the whole system, so they are deliberately rare. A raw statistical spike never
        pages anyone: a deploy restart trips the same detectors as an outage, and the judging stage is what
        keeps it off your phone.
      </p>

      <h2 id="reasons">What pages you</h2>
      <p>Three things, and only three:</p>
      <ol>
        <li>
          <strong>A real incident</strong> that the AI judged at or above your threshold (<code>ALERT_MIN_SEVERITY</code>,
          default <code>high</code>).
        </li>
        <li>
          <strong>A silent service</strong>: one that normally logs steadily and has stopped. No model rates these,
          so the severity threshold does not apply.
        </li>
        <li>
          <strong>Suspected prompt injection</strong>: a window whose log text was addressed to the AI, when its
          verdict would not otherwise have paged. This check runs before the model and does not depend on it. See{" "}
          <Link href="/docs/security">Security</Link>.
        </li>
      </ol>
      <p>
        Alerts never carry a suggested fix. They link to the incident page, where the reasoning is.
      </p>

      <h2 id="channels">Where it goes</h2>
      <p>Set any combination in <code>.env</code>. With none set, alerts print to the terminal instead.</p>
      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>Variable</th><th>What it does</th></tr>
          </thead>
          <tbody>
            <tr><td><code>SLACK_WEBHOOK_URL</code></td><td>A Slack incoming webhook.</td></tr>
            <tr><td><code>DISCORD_WEBHOOK_URL</code></td><td>A Discord channel webhook (Channel settings, Integrations, Webhooks).</td></tr>
            <tr><td><code>RESEND_API_KEY</code>, <code>EMAIL_FROM</code>, <code>EMAIL_TO</code></td><td>Email through Resend. All three or none. <code>EMAIL_FROM</code> must be on a domain verified there; <code>EMAIL_TO</code> is comma-separated, up to 10.</td></tr>
            <tr><td><code>ALERT_WEBHOOK_URL</code></td><td>Any endpoint that accepts a JSON POST.</td></tr>
            <tr><td><code>ALERT_WEBHOOK_SECRET</code></td><td>Signs requests to the webhook (below). Unsigned when empty.</td></tr>
            <tr><td><code>ALERT_MIN_SEVERITY</code></td><td><code>low</code>, <code>medium</code>, <code>high</code> or <code>critical</code>. Default <code>high</code>.</td></tr>
            <tr><td><code>DASHBOARD_URL</code></td><td>Where the links in alerts point. Default <code>http://localhost:3000</code>.</td></tr>
          </tbody>
        </table>
      </div>
      <Callout>
        <p>
          Prove a channel works before you need it: <code>pnpm alert --test</code> sends a clearly marked test
          message to every configured channel, records nothing, and exits non-zero (with the network error) if
          one fails. Preview what is due without sending: <code>pnpm alert --dry-run</code>.{" "}
          <code>pnpm watch</code> sends alerts itself on every tick.
        </p>
      </Callout>

      <h2 id="delivery">Delivery rules</h2>
      <ul>
        <li>Each reason for an incident is sent once. A success is never repeated.</li>
        <li>A channel that fails is retried, up to three attempts, independently of the others.</li>
        <li>
          Only anomalies from the last six hours are considered, so adding a channel to an old database does not
          replay its history.
        </li>
        <li>Every attempt is stored, so you can see what was sent and what failed.</li>
      </ul>

      <h2 id="safety">Why alert text is escaped</h2>
      <p>
        An alert contains a model&apos;s summary and raw error lines. Those come from logs, and anyone who can
        influence a log line can influence an alert. So each channel neutralises what it can render:
      </p>
      <ul>
        <li><strong>Slack:</strong> text is escaped and link previews are off, so a log line cannot become a mention or a preview fetch.</li>
        <li><strong>Discord:</strong> mentions are disabled in the payload, masked links are escaped and previews are suppressed.</li>
        <li><strong>Email:</strong> plain text with a one-line subject, never HTML.</li>
      </ul>

      <h2 id="verify">Verifying a signed webhook</h2>
      <p>
        With <code>ALERT_WEBHOOK_SECRET</code> set, each request carries two headers: <code>X-Obs-Timestamp</code>{" "}
        (unix seconds) and <code>X-Obs-Signature</code> (<code>v1=&lt;hex&gt;</code>). The hex is an HMAC-SHA256, keyed
        with your secret, of the timestamp, a dot, and the <strong>raw</strong> request body. Recompute it from the raw
        bytes, compare in constant time, and reject an old timestamp: that is what stops a captured request being
        replayed.
      </p>
      <Code title="verify.js">{`import { createHmac, timingSafeEqual } from "node:crypto";

export function isValid(rawBody, headers, secret, toleranceSeconds = 300) {
  const timestamp = headers["x-obs-timestamp"];
  const signature = headers["x-obs-signature"] ?? "";
  if (!timestamp || Math.abs(Date.now() / 1000 - Number(timestamp)) > toleranceSeconds) return false;

  const expected = "v1=" + createHmac("sha256", secret).update(timestamp + "." + rawBody).digest("hex");
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}`}</Code>
      <p>
        Use the body exactly as received, before any JSON parsing: re-serialising it changes the bytes and the
        signature will not match.
      </p>
    </DocPage>
  );
}
