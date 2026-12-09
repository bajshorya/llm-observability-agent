/**
 * What the home page shows before there is a timeline: three states, each
 * answering "what do I do next". All server-rendered, no client JavaScript, and
 * read-only like everything here. The two states that are waiting on something
 * refresh themselves every few seconds with a meta tag, so the page changes
 * on its own the moment the backend starts or the first log lands.
 */

import { detectionConfig } from "@obs/backend/src/detection/config";
import { formatAge } from "@/lib/format";
import { ingestHealth, sendSnippets } from "@/lib/first-run";
import type { IngestService } from "@/lib/queries";

const REFRESH_SECONDS = "5";

export function NoDatabase() {
  return (
    <div className="empty">
      <meta httpEquiv="refresh" content={REFRESH_SECONDS} />
      <h2>Waiting for the backend</h2>
      <p>
        There is no database yet, or it is from an older version. The backend creates or upgrades it when
        it starts, and this page checks every few seconds, so it will fill in on its own:
      </p>
      <pre>{`pnpm backend          # from a checkout
docker compose up     # or the whole stack`}</pre>
    </div>
  );
}

function Snippets({ now }: { now: Date }) {
  const snippets = sendSnippets({ now, hasKey: Boolean(process.env["INGEST_API_KEY"]?.trim()) });
  return (
    <>
      <details open>
        <summary>Any language: curl</summary>
        <pre>{snippets.curl}</pre>
      </details>
      <details>
        <summary>OpenTelemetry: no code change</summary>
        <pre>{snippets.otlp}</pre>
      </details>
      <details>
        <summary>Node.js: @obs/client, pino or winston</summary>
        <pre>{snippets.node}</pre>
        <p>
          <code className="mono">@obs/client</code> is not on npm yet: use it from this repository&apos;s
          workspace, or send with curl or OpenTelemetry.
        </p>
      </details>
      <details>
        <summary>Python: the logging module</summary>
        <pre>{snippets.python}</pre>
        <p>
          Not on PyPI yet: add <code className="mono">packages/client-python</code> from this repository to
          your path.
        </p>
      </details>
    </>
  );
}

export function NoLogs({ now }: { now: Date }) {
  return (
    <div className="empty">
      <meta httpEquiv="refresh" content={REFRESH_SECONDS} />
      <h2>Waiting for your first log</h2>
      <p>
        The backend is running and the database is empty. Send one line and this page will turn into a
        service list. Adjust the host if the backend is not on localhost:4000.
      </p>
      <Snippets now={now} />
      <details>
        <summary>Just want to see it work?</summary>
        <pre>{`pnpm demo`}</pre>
      </details>
    </div>
  );
}

export function LogsButNoAnomalies({ services, now }: { services: IngestService[]; now: Date }) {
  const rolledUp = services.some((service) => service.linesLastHour !== null);
  return (
    <div className="empty">
      <h2>
        Receiving logs from {services.length} service{services.length === 1 ? "" : "s"}. Nothing unusual yet.
      </h2>
      <table className="calls">
        <thead>
          <tr>
            <th>Service</th>
            <th>Status</th>
            <th>Last log</th>
            <th>Lines, last hour</th>
          </tr>
        </thead>
        <tbody>
          {services.map((service) => (
            <tr key={service.service}>
              <td className="mono">{service.service}</td>
              <td><span className={`pill ${ingestHealth(service.lastLogAt, now)}`}>{ingestHealth(service.lastLogAt, now)}</span></td>
              <td>{formatAge(service.lastLogAt, now)}</td>
              <td>{service.linesLastHour ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        {rolledUp
          ? `Detection compares each five-minute window with the hour before it, and needs at least ${detectionConfig.minBaselineMinutes} minutes of history per service before it will judge one. An anomaly appears here the first time a window departs from that baseline.`
          : "Detection has not run yet. It runs inside `pnpm watch` (or `docker compose up`), every 30 seconds; start it and the line counts above will fill in."}
      </p>
      <p>This page refreshes itself every 30 seconds while it is open.</p>
    </div>
  );
}
