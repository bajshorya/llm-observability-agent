import { Callout, DocPage, docMetadata } from "../doc-page";

export const metadata = docMetadata("configuration");

type Row = [name: string, fallback: string, what: string];

function Vars({ rows }: { rows: Row[] }) {
  return (
    <div className="tablewrap">
      <table>
        <thead>
          <tr><th>Variable</th><th>Default</th><th>What it does</th></tr>
        </thead>
        <tbody>
          {rows.map(([name, fallback, what]) => (
            <tr key={name}>
              <td><code>{name}</code></td>
              <td>{fallback === "" ? "none" : <code>{fallback}</code>}</td>
              <td>{what}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function Configuration() {
  return (
    <DocPage slug="configuration">
      <p>
        Everything is configured through environment variables, normally in a <code>.env</code> file at the root of
        the repository (copy <code>.env.example</code>). Every setting has a working default, and a line left empty
        (<code>KEY=</code>) means &quot;use the default&quot;. A variable already set in your shell wins over the file.
      </p>

      <h2 id="backend">Backend</h2>
      <Vars rows={[
        ["PORT", "4000", "The ingestion API's port."],
        ["HOST", "127.0.0.1", "The interface to listen on. Loopback keeps an open ingest reachable only from this machine. Set 0.0.0.0 only with INGEST_API_KEY, and put HTTPS in front."],
        ["DATABASE_URL", "file:./data/dev.db", "The SQLite file. Relative paths resolve from the repository root. It is created and migrated on first open."],
        ["INGEST_API_KEY", "", "When set, POST /ingest and POST /deploys require Authorization: Bearer <key>. Empty means ingest is open."],
        ["LOG_RETENTION_DAYS", "14", "How long raw logs are kept. 0 keeps them forever."],
        ["ROLLUP_RETENTION_DAYS", "90", "How long per-minute rollups are kept. 0 keeps them forever."],
      ]} />

      <h2 id="sending">Sending logs from this repository</h2>
      <Vars rows={[
        ["INGEST_URL", "http://localhost:4000/ingest", "Where the traffic generator (pnpm generate) sends. It also reads INGEST_API_KEY."],
      ]} />

      <h2 id="ai">AI provider</h2>
      <Vars rows={[
        ["LLM_PROVIDER", "stub", "gemini, nvidia, openrouter, ollama or stub. The stub is deterministic and offline."],
        ["LLM_MODEL", "", "Overrides the provider's default model. Free-tier quotas are per model, so this is also the way past a daily limit."],
        ["GEMINI_API_KEY", "", "Google AI Studio key."],
        ["NVIDIA_API_KEY", "", "NVIDIA NIM developer key."],
        ["OPENROUTER_API_KEY", "", "OpenRouter key."],
        ["OLLAMA_BASE_URL", "http://localhost:11434", "Where Ollama listens. No key needed."],
        ["LLM_TEMPERATURE", "0.1", "Sampling temperature. Change it only to test repeatability."],
        ["WATCH_ARGS", "", "Docker only: the flags passed to the watch loop, for example --llm --budget 15."],
      ]} />

      <h2 id="commits">Commits and diagnosis</h2>
      <Vars rows={[
        ["TARGET_REPO_PATH", "./fixtures/orders-api", "A git checkout of the service you monitor. The default is a built-in demo repository."],
        ["GITHUB_REPO", "", "owner/name. When set, history is read through the GitHub API instead of a checkout."],
        ["GITHUB_TOKEN", "", "A fine-grained, read-only Contents token. Needed for private repositories; raises the limit from 60 to 5,000 requests an hour."],
        ["GITHUB_API_URL", "", "For GitHub Enterprise."],
        ["CORRELATION_DIFFS", "0", "1 includes diff hunks in the commit-matching packet. Measured to help some models and hurt others."],
      ]} />

      <h2 id="alerts">Alerts</h2>
      <Vars rows={[
        ["SLACK_WEBHOOK_URL", "", "A Slack incoming webhook."],
        ["DISCORD_WEBHOOK_URL", "", "A Discord channel webhook."],
        ["ALERT_WEBHOOK_URL", "", "Any endpoint that takes a JSON POST."],
        ["ALERT_WEBHOOK_SECRET", "", "Signs requests to ALERT_WEBHOOK_URL with HMAC-SHA256. Unsigned when empty."],
        ["RESEND_API_KEY, EMAIL_FROM, EMAIL_TO", "", "Email through Resend. All three or none. EMAIL_TO is comma-separated, up to 10."],
        ["ALERT_MIN_SEVERITY", "high", "The lowest AI severity that pages: low, medium, high or critical. Silence alerts ignore it."],
        ["DASHBOARD_URL", "http://localhost:3000", "Where the links in alerts point."],
      ]} />

      <h2 id="dashboard">Dashboard</h2>
      <Vars rows={[
        ["DASHBOARD_PASSWORD", "", "When set, every dashboard page asks for it (HTTP Basic, any username). This includes these docs."],
        ["HOST", "127.0.0.1", "For the dashboard, read from the shell, not .env, so exposing the backend never exposes the dashboard by accident."],
        ["DASHBOARD_PORT", "3000", "The dashboard's port, also read from the shell."],
      ]} />
      <Callout>
        <p>
          The backend and the dashboard read <code>HOST</code> from different places on purpose.{" "}
          <code>HOST=0.0.0.0 pnpm dashboard:start</code> exposes the dashboard; a <code>HOST=0.0.0.0</code> in{" "}
          <code>.env</code> exposes only the backend.
        </p>
      </Callout>

      <h2 id="watch">Command-line flags worth knowing</h2>
      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>Command</th><th>What it does</th></tr>
          </thead>
          <tbody>
            <tr><td><code>pnpm watch</code></td><td>Detection and alerts every 30 seconds. Never calls a model.</td></tr>
            <tr><td><code>pnpm watch --classify</code></td><td>Also judges new anomalies.</td></tr>
            <tr><td><code>pnpm watch --llm --budget 15</code></td><td>Judges, matches commits and diagnoses, at most 15 model requests per UTC day.</td></tr>
            <tr><td><code>pnpm watch --once</code></td><td>One tick, then exit.</td></tr>
            <tr><td><code>pnpm detect</code></td><td>Roll up and run the detectors once. Free.</td></tr>
            <tr><td><code>pnpm checkup</code></td><td>What is working and what to fix. Read-only; <code>--check-llm</code> also proves the AI key with one tiny request; <code>--json</code> for scripts.</td></tr>
            <tr><td><code>pnpm onboard</code></td><td>Questions in, <code>.env</code> out. Keeps the lines you already have; secrets are typed hidden.</td></tr>
            <tr><td><code>pnpm demo</code></td><td>Load sample traffic and one incident into a running, empty instance.</td></tr>
            <tr><td><code>pnpm alert --test</code></td><td>Send a marked test message to every configured channel.</td></tr>
            <tr><td><code>pnpm alert --dry-run</code></td><td>Show what would be sent. Sends and records nothing.</td></tr>
            <tr><td><code>pnpm retention --dry-run</code></td><td>Show what retention would delete.</td></tr>
            <tr><td><code>pnpm audit --prod</code></td><td>Check production dependencies for known vulnerabilities.</td></tr>
          </tbody>
        </table>
      </div>
    </DocPage>
  );
}
