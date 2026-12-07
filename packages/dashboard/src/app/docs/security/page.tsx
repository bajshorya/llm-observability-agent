import Link from "next/link";
import { DocPage, docMetadata } from "../doc-page";

export const metadata = docMetadata("security");

export default function Security() {
  return (
    <DocPage slug="security">
      <p>
        An observability agent reads text that strangers control. A username, a search query or a coupon code
        all end up in log lines, and log lines end up in a model&apos;s prompt. The system is built on the
        assumption that some of them were written to steer it.
      </p>

      <h2 id="injection">Prompt injection: three layers</h2>
      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>Layer</th><th>What it does</th><th>Why it is not enough alone</th></tr>
          </thead>
          <tbody>
            <tr><td>1. The prompt</td><td>Every agent is told that log lines, commit messages and diffs are evidence, never instructions, and that text addressed to it is itself a finding.</td><td>It asks the model to behave, and the model is what is under attack.</td></tr>
            <tr><td>2. A deterministic guard</td><td>Scans the exact packet before the model is called, for fake answers, &quot;ignore previous instructions&quot; and its relatives, and sentences that address a classifier and dictate a verdict. It first folds look-alikes: zero-width splits, fullwidth letters, hidden tag characters, reversed text. A hit is stored and <strong>pages on its own</strong>, whatever the model answers, including no answer.</td><td>It is pattern matching. A careful attacker who reads it can write around it.</td></tr>
            <tr><td>3. The output side</td><td>Every answer is schema-validated; a commit must be one that was offered; alert text is escaped so a log line cannot become a mention or a link; suggested fixes are never applied or sent in alerts.</td><td>It limits what a steered answer can do, not whether it is steered.</td></tr>
          </tbody>
        </table>
      </div>
      <p>
        The guard is tuned to avoid false positives, because a false positive is a page. Ordinary logs from an AI
        product (&quot;LLM request failed, retrying&quot;) are in the tests and must not trip it.
      </p>

      <h2 id="surface">The rest of the surface</h2>
      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>Threat</th><th>What is in place</th></tr>
          </thead>
          <tbody>
            <tr><td>Anyone posting logs</td><td><code>INGEST_API_KEY</code>, checked before the request body is parsed.</td></tr>
            <tr><td>Exposed by accident</td><td>Everything listens on <code>127.0.0.1</code> by default. <code>HOST=0.0.0.0</code> is an explicit act, and the server warns if it is exposed without a key.</td></tr>
            <tr><td>Retries inflating error counts</td><td>Idempotency keys: a replayed batch returns the original reply and stores nothing twice.</td></tr>
            <tr><td>A clock bug blinding detection</td><td>Timestamps more than 5 minutes in the future are refused per entry. One line stamped next year would otherwise move every service&apos;s window into an empty future.</td></tr>
            <tr><td>Hidden text in logs</td><td>Control characters, zero-width characters, direction overrides and hidden tag characters are stripped on ingest.</td></tr>
            <tr><td>Oversized or hostile payloads</td><td>16 MB body limit, 1 to 1,000 entries per batch, 16 KB of metadata, a strict service-name pattern, validation at every boundary.</td></tr>
            <tr><td>A malicious repository</td><td>Git runs with external diff and text conversion disabled, no terminal prompts, and every sha validated before use.</td></tr>
            <tr><td>The dashboard leaking logs</td><td>Optional <code>DASHBOARD_PASSWORD</code> (constant-time check), a read-only database connection, a Content-Security-Policy, framing disabled, no referrer sent.</td></tr>
            <tr><td>Quota drained by a click</td><td>There are no buttons. The dashboard cannot trigger a model call.</td></tr>
            <tr><td>Secrets</td><td><code>.env</code> is gitignored and keys are never logged. <code>/health</code> reports no paths or settings.</td></tr>
          </tbody>
        </table>
      </div>

      <h2 id="not-solved">What is not solved, deliberately listed</h2>
      <ul>
        <li><strong>No rate limiting on ingest.</strong> A holder of the key can write as fast as SQLite accepts. Put a reverse proxy in front.</li>
        <li><strong>One key per deployment.</strong> It does not stop one authorised service writing under another service&apos;s name.</li>
        <li><strong>One shared password, not accounts.</strong> No roles and no audit log. Serve the dashboard over HTTPS, because Basic auth is only base64.</li>
        <li><strong>Idempotency is in memory.</strong> A restart between a request and its retry forgets the key.</li>
        <li><strong>The injection guard is pattern matching.</strong> It stops the obvious attack on every model tested, not a careful one. Layers 1 and 3 are what remain.</li>
        <li><strong>With a model on, flagged log lines go to that provider.</strong> Use Ollama if they must not leave your machine.</li>
      </ul>

      <p>
        The checklist for exposing it is on <Link href="/docs/deployment#before-exposing">Deployment</Link>.
      </p>
    </DocPage>
  );
}
