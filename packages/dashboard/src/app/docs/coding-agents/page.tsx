import Link from "next/link";
import { Callout, Code, DocPage, docMetadata } from "../doc-page";

export const metadata = docMetadata("coding-agents");

export default function CodingAgents() {
  return (
    <DocPage slug="coding-agents">
      <p>
        A small <a href="https://modelcontextprotocol.io">Model Context Protocol</a> server lets Claude Code,
        Cursor or any MCP client ask what broke and which commit did it, so you can go from an alert to a fix
        without leaving your editor.
      </p>

      <h2 id="connect">Connect it</h2>
      <p>With Claude Code:</p>
      <Code title="terminal">{`claude mcp add obs-agent -- pnpm --silent --dir /absolute/path/to/llm-observability-agent mcp`}</Code>
      <p>Or in any client&apos;s JSON configuration:</p>
      <Code title="mcp config">{`{
  "mcpServers": {
    "obs-agent": {
      "command": "pnpm",
      "args": ["--silent", "--dir", "/absolute/path/to/llm-observability-agent", "mcp"]
    }
  }
}`}</Code>
      <Callout kind="warn">
        <p>
          Keep <code>--silent</code>. Without it pnpm prints a banner on standard output, which is the channel the
          protocol uses, and the client will fail to connect.
        </p>
      </Callout>

      <h2 id="tools">The three tools</h2>
      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>Tool</th><th>Returns</th></tr>
          </thead>
          <tbody>
            <tr><td><code>list_incidents</code></td><td>Incidents, newest first. Real ones by default.</td></tr>
            <tr><td><code>get_incident</code></td><td>One incident: the verdict, the blamed commit (or <code>null</code>), the root cause and a suggested fix. The fix is <strong>not applied</strong>.</td></tr>
            <tr><td><code>get_costs</code></td><td>How many model requests and tokens the agent has used, by stage and day, and today&apos;s count per model against free-tier limits.</td></tr>
          </tbody>
        </table>
      </div>
      <p>
        An example conversation: ask your agent &quot;what is broken right now?&quot;, then &quot;show me the incident on
        orders-api and propose the change&quot;. It reads the incident and its diagnosis, and you review and apply
        the change in your own repository as you would any other.
      </p>

      <h2 id="safety">What it deliberately cannot do</h2>
      <ul>
        <li>
          <strong>It never calls a model.</strong> No tool classifies, matches or diagnoses, because each of those
          spends quota, and a tool an agent can call in a loop would drain a day of it.
        </li>
        <li>
          <strong>It cannot write.</strong> SQLite itself opens the database read-only.
        </li>
        <li>
          <strong>It labels untrusted text.</strong> Every response carries a notice that its text was derived from
          logs and commit messages and may have been written by an attacker. An incident that the injection check
          flagged shows that check&apos;s evidence next to it.
        </li>
      </ul>

      <h2 id="docker">Using it with Docker</h2>
      <p>
        The server reads the SQLite file directly, so it needs file access to it. It cannot read the database
        that lives inside the Docker volume from your host. Either run the backend and watch loop from a
        checkout (so the database is a normal file), or mount a host directory for the data instead of the named
        volume. See <Link href="/docs/deployment">Deployment</Link>.
      </p>
    </DocPage>
  );
}
