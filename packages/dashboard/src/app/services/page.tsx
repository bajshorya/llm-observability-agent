/**
 * Every service at a glance: is it talking, how busy is it, how many of its
 * lines are errors, and does it have anomalies open. The question this answers
 * is "is anything wrong anywhere", before choosing which anomaly to read.
 *
 * Read-only like every page here: it reads the database and nothing on this
 * page can classify, correlate or re-run anything. Server-rendered, no client
 * JavaScript. With no database or no logs it shows the same first-run states as
 * the home page.
 */

import Link from "next/link";
import { Shell } from "../shell";
import { formatAge } from "@/lib/format";
import { ingestHealth } from "@/lib/first-run";
import { NoDatabaseError } from "@/lib/db";
import { getServiceOverview } from "@/lib/queries";
import { pageScope } from "@/lib/scope";
import { errorRateLabel, sortServices } from "@/lib/services";
import { NoDatabase, NoLogs } from "../first-run";

export const dynamic = "force-dynamic";

export default async function ServicesPage() {
  const now = new Date();
  let services;
  try {
    services = await getServiceOverview(pageScope(), now);
  } catch (error) {
    if (error instanceof NoDatabaseError) return <Shell active="services"><NoDatabase /></Shell>;
    throw error;
  }
  if (services.length === 0) return <Shell active="services"><NoLogs now={now} /></Shell>;

  const sorted = sortServices(services, now);
  const needAttention = sorted.filter(
    (row) => row.openAnomalies > 0 || ingestHealth(row.lastLogAt, now) === "stale",
  ).length;

  return (
    <Shell active="services">
      <header className="site">
        <h1>Services</h1>
        <p>
          {services.length} service{services.length === 1 ? "" : "s"}
          {needAttention > 0 ? `, ${needAttention} needing a look` : ", none needing a look"}. The last-hour columns fill
          in once detection has run (<code className="mono">pnpm watch</code>).
        </p>
      </header>
      <table className="calls">
        <thead>
          <tr>
            <th>Service</th>
            <th>Status</th>
            <th>Last log</th>
            <th>Lines, last hour</th>
            <th>Error rate</th>
            <th>Open anomalies</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => (
            <tr key={row.service}>
              <td className="mono">
                <Link href={`/anomalies?service=${encodeURIComponent(row.service)}`}>{row.service}</Link>
              </td>
              <td><span className={`pill ${ingestHealth(row.lastLogAt, now)}`}>{ingestHealth(row.lastLogAt, now)}</span></td>
              <td>{formatAge(row.lastLogAt, now)}</td>
              <td>{row.linesLastHour ?? "—"}</td>
              <td>{errorRateLabel(row.errorsLastHour, row.linesLastHour)}</td>
              <td>{row.openAnomalies > 0 ? row.openAnomalies : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Shell>
  );
}
