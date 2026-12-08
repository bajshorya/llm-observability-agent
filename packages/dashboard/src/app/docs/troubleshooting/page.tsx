import Link from "next/link";
import { Callout, Code, DocPage, docMetadata } from "../doc-page";

export const metadata = docMetadata("troubleshooting");

export default function Troubleshooting() {
  return (
    <DocPage slug="troubleshooting">
      <p>
        The things that actually go wrong, with the cause and the fix. Find the symptom, not the component.
      </p>
      <Callout>
        <p>
          Start with <code>pnpm checkup</code>. It checks the backend, the database, whether logs are arriving,
          the AI key, the alert channels and your exposure, and prints the fix beside each problem. Most of this
          page is what it already tells you.
        </p>
      </Callout>

      <h2 id="dashboard">The dashboard</h2>

      <h3 id="waiting-backend">&quot;Waiting for the backend&quot;</h3>
      <p>
        The dashboard cannot find a database file. Start the backend (<code>pnpm backend</code> or{" "}
        <code>docker compose up</code>); the page checks every few seconds and fills in by itself. If the backend
        is running and you still see it, the two are reading different files: the dashboard and the commands run
        from a checkout use <code>DATABASE_URL</code> from <code>.env</code>, while the Docker containers use a
        file inside their volume. Check that the one you started and the one you are looking at are the same.
      </p>

      <h3 id="waiting-log">&quot;Waiting for your first log&quot;</h3>
      <p>
        The database exists and is empty. Send a log (see the <Link href="/docs">Quickstart</Link>). If you did and
        it did not appear, check the reply: <code>401</code> means a key is required, and <code>400</code> means
        every entry was refused (the body says why).
      </p>

      <h3 id="no-anomalies">Logs arrive but nothing is ever flagged</h3>
      <ul>
        <li>
          <strong>Not enough history.</strong> A service needs 30 minutes of baseline before it is judged. Backfill
          with <code>pnpm generate backfill --minutes 120</code> to skip the wait.
        </li>
        <li>
          <strong>The watch loop is not running.</strong> Detection runs in <code>pnpm watch</code> (or the{" "}
          <code>watch</code> container). If the Services page shows a dash in the last-hour columns, it has not run
          yet.
        </li>
        <li>
          <strong>Nothing is actually unusual.</strong> That is the system working. The detectors have floors, so a
          small bump on a quiet service is not flagged.
        </li>
      </ul>

      <h3 id="stale">Every service shows &quot;stale&quot;</h3>
      <p>
        Stale means no log in the last 30 minutes (quiet is 2 to 30, receiving is under 2). If you loaded old demo
        data, that is expected.
      </p>

      <h2 id="ingest">Sending logs</h2>

      <h3 id="400">Every entry is refused with 400</h3>
      <p>The body lists the reason for each. The usual ones:</p>
      <ul>
        <li><strong>Timestamp before 2000:</strong> you sent epoch <em>seconds</em>. It must be milliseconds, or an ISO-8601 string.</li>
        <li><strong>Timestamp too far in the future:</strong> a clock is wrong. More than 5 minutes ahead is refused.</li>
        <li><strong>Service name:</strong> letters, digits, <code>.</code>, <code>-</code> and <code>_</code> only, starting with a letter or digit. No spaces.</li>
        <li><strong>Level:</strong> only <code>info</code>, <code>warn</code>, <code>error</code> and <code>fatal</code>. There is no <code>debug</code>.</li>
      </ul>

      <h3 id="401">401 Unauthorized</h3>
      <p>
        <code>INGEST_API_KEY</code> is set, so every request needs <code>Authorization: Bearer &lt;key&gt;</code>. For
        OpenTelemetry, set <code>OTEL_EXPORTER_OTLP_HEADERS</code>.
      </p>

      <h3 id="otlp-415">OpenTelemetry returns 415</h3>
      <p>
        Only OTLP over HTTP with a JSON body is supported. Set <code>OTEL_EXPORTER_OTLP_LOGS_PROTOCOL=http/json</code>.
      </p>

      <h2 id="ai">The AI</h2>

      <h3 id="gemini-429">Gemini answers 429</h3>
      <p>
        There are two limits, 5 a minute and 20 a day, per model, with similar errors. The number after{" "}
        <code>limit:</code> in the message says which. The per-minute one clears in under a minute and the agent
        waits once for it. For the daily one, set <code>LLM_MODEL</code> to a different model, because quotas are per
        model.
      </p>

      <h3 id="nvidia">NVIDIA answers 410 or 404</h3>
      <p>
        <code>410</code> means the model was retired. A <code>404</code> that names a &quot;Function&quot; means it is listed
        but not served to a free account. List what your key can reach before choosing another:
      </p>
      <Code title="terminal">{`curl -s https://integrate.api.nvidia.com/v1/models -H "Authorization: Bearer $NVIDIA_API_KEY"`}</Code>

      <h3 id="ollama">Ollama gives no valid answer</h3>
      <p>
        The default model, <code>llama3.1:8b</code>, may not be installed. Run <code>ollama list</code> and set{" "}
        <code>LLM_MODEL</code> to one you have. A missing model is counted as &quot;no answer&quot;, not as a wrong
        answer, which is easy to read as the model doing badly.
      </p>

      <h3 id="stub">The summary says &quot;no model was called&quot;</h3>
      <p>
        <code>LLM_PROVIDER</code> is <code>stub</code> (the default), or the watch loop was started without{" "}
        <code>--llm</code>. See <Link href="/docs/ai-providers#enable">AI providers</Link>.
      </p>

      <h3 id="no-repo">Commit matching cannot find a repository in Docker</h3>
      <p>
        The compose file does not mount a checkout. Set <code>GITHUB_REPO</code> (and <code>GITHUB_TOKEN</code>) in{" "}
        <code>.env</code> instead.
      </p>

      <h2 id="alerts">Alerts</h2>

      <h3 id="alerts-terminal">Alerts print to the terminal and nowhere else</h3>
      <p>No channel is configured. Set one in <code>.env</code> (see <Link href="/docs/alerts">Alerts</Link>), then restart the watch loop.</p>

      <h3 id="no-page">An incident happened and nothing paged</h3>
      <p>
        Only three things page. Check the incident&apos;s severity against <code>ALERT_MIN_SEVERITY</code> (the
        default is <code>high</code>, so a medium incident is shown but does not page), and check it was judged at
        all, since without <code>--llm</code> nothing is judged. <code>pnpm alert --dry-run</code> shows what is due.
      </p>

      <h2 id="other">Other</h2>

      <h3 id="mcp">The MCP client cannot connect</h3>
      <p>
        The server&apos;s output must be only protocol messages. Use <code>pnpm --silent</code> in the command, as in{" "}
        <Link href="/docs/coding-agents">Coding agents</Link>.
      </p>

      <h3 id="demo-vanished">My old demo data disappeared</h3>
      <p>
        Retention deletes logs older than 14 days, hourly, while the watch loop runs. Set{" "}
        <code>LOG_RETENTION_DAYS=0</code> before you load old data.
      </p>

      <h3 id="zsh">zsh: &quot;Unexpected argument &apos;#&apos;&quot;</h3>
      <p>
        zsh does not treat <code>#</code> as a comment in an interactive shell by default, so a pasted command with a
        trailing comment fails. Run <code>setopt interactive_comments</code> once, or add it to <code>~/.zshrc</code>.
      </p>

      <Callout>
        <p>
          Still stuck? The incident page shows every stage&apos;s exact input, and <code>pnpm classify --preview</code>{" "}
          prints a prompt without calling anything. If it looks like a bug, open an issue on GitHub with the command
          you ran and its output, and leave out any keys.
        </p>
      </Callout>
    </DocPage>
  );
}
