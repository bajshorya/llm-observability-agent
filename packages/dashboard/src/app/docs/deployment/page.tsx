import Link from "next/link";
import { Callout, Code, DocPage, docMetadata } from "../doc-page";

export const metadata = docMetadata("deployment");

export default function Deployment() {
  return (
    <DocPage slug="deployment">
      <p>
        This is a single-node system: three processes sharing one SQLite file. That is deliberate, and it is
        enough for a small team. This page covers running it properly, and where it would stop.
      </p>

      <h2 id="processes">What runs</h2>
      <Code title="terminal">{`pnpm backend                            # the ingestion API
pnpm watch --llm --budget 15            # detect, judge, match, diagnose, alert; prunes old data hourly
pnpm dashboard:build && pnpm dashboard:start`}</Code>
      <p>
        Run them under a process manager such as systemd or pm2, or as separate containers.{" "}
        <code>watch</code> finishes its current tick and exits cleanly on SIGTERM, which is what{" "}
        <code>docker stop</code> and systemd send.
      </p>

      <h2 id="docker">Docker</h2>
      <Code title="terminal">{`docker compose up -d`}</Code>
      <p>
        Three services come from one image: the backend, the watch loop and the dashboard. They share one volume
        for the database and publish ports on the host&apos;s loopback only (<code>127.0.0.1:4000</code> and{" "}
        <code>127.0.0.1:3000</code>). Settings and keys come from your <code>.env</code>. The watch loop calls no
        model unless you set <code>WATCH_ARGS</code>, for example <code>--llm --budget 15</code>.
      </p>
      <Callout kind="warn">
        <p>
          Inside the containers the services listen on every interface, which is why <code>INGEST_API_KEY</code> and{" "}
          <code>DASHBOARD_PASSWORD</code> matter. Set both before you publish a port anywhere.
        </p>
      </Callout>
      <p>
        The compose file pins <code>DATABASE_URL</code> to the volume, so a value in your <code>.env</code> cannot
        point the containers somewhere else. Commit matching with <code>--llm</code> needs a repository to read,
        which the compose file does not mount: use <code>GITHUB_REPO</code> (see{" "}
        <Link href="/docs/commits">Commits and deploys</Link>).
      </p>

      <h2 id="before-exposing">Set these before exposing anything</h2>
      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>Setting</th><th>Why</th></tr>
          </thead>
          <tbody>
            <tr><td><code>INGEST_API_KEY</code></td><td>Otherwise anyone who can reach the port writes into the AI&apos;s prompts. <code>openssl rand -hex 32</code>.</td></tr>
            <tr><td><code>DASHBOARD_PASSWORD</code></td><td>The dashboard shows raw logs, diffs and suggested fixes.</td></tr>
            <tr><td><code>HOST=0.0.0.0</code></td><td>Only when it must be reachable off the machine. The backend reads it from <code>.env</code>; the dashboard reads <code>HOST</code> and <code>DASHBOARD_PORT</code> from the shell.</td></tr>
            <tr><td>HTTPS and rate limiting</td><td>Put a reverse proxy in front. The dashboard&apos;s password is HTTP Basic, which is only base64, and ingest has no rate limit of its own.</td></tr>
            <tr><td><code>LLM_PROVIDER</code> and its key</td><td>Otherwise the offline stub runs.</td></tr>
            <tr><td>An alert channel</td><td>Otherwise alerts only print to the terminal.</td></tr>
          </tbody>
        </table>
      </div>

      <h2 id="health">Health checks</h2>
      <p>
        <code>GET /health</code> on the backend returns <code>{`{status, lastIngestedLogAt}`}</code>, or{" "}
        <code>503</code> if the database cannot be reached. That is enough for a load balancer, and{" "}
        <code>lastIngestedLogAt</code> is how you spot a sender that has stalled.
      </p>

      <h2 id="data">Data, retention and backups</h2>
      <ul>
        <li>
          <strong>Created on first use.</strong> The database is created and migrated by whichever process opens
          it first, so upgrading is a restart.
        </li>
        <li>
          <strong>Retention.</strong> Raw logs are kept 14 days and per-minute rollups 90 (
          <code>LOG_RETENTION_DAYS</code>, <code>ROLLUP_RETENTION_DAYS</code>; <code>0</code> keeps forever).{" "}
          <code>watch</code> prunes hourly, or run <code>pnpm retention</code> once (<code>--dry-run</code> to
          preview). Verdicts, commit matches, diagnoses, model calls and alerts are <strong>never</strong> deleted.
        </li>
        <li>
          <strong>Disk.</strong> Pruning frees space inside the file but does not shrink it. Run{" "}
          <code>VACUUM</code> by hand if you need the space back.
        </li>
        <li>
          <strong>Backups.</strong> This is safe while it runs:
        </li>
      </ul>
      <Code title="terminal">{`sqlite3 data/dev.db ".backup backup.db"`}</Code>
      <Callout>
        <p>
          Old demo data is pruned too. If you load data older than 14 days to experiment, set{" "}
          <code>LOG_RETENTION_DAYS=0</code> first, or the next hourly prune will delete it.
        </p>
      </Callout>

      <h2 id="scale">How far it goes</h2>
      <p>
        Measured on a laptop: about 7,000 to 11,000 log lines a second sustained into ingest, and at 300,000
        lines across 20 services a detection pass takes about 0.45 seconds and a rollup 0.8. That is a single
        node. Past it, the path is Postgres (the schema is built to make that a change of column builders and
        driver) and a queue in front of ingest. Neither is built.
      </p>
    </DocPage>
  );
}
