/**
 * The pure half of the services overview: ordering and wording. No database,
 * clock or environment, so the tests need no fixtures.
 */

import { ingestHealth, type IngestHealth } from "./first-run";

export interface ServiceRow {
  service: string;
  lastLogAt: Date;
  /** From the rollup; null until detection has run once. */
  linesLastHour: number | null;
  errorsLastHour: number | null;
  /** Anomalies not yet resolved. */
  openAnomalies: number;
}

/** "3.2%", "0%", or an em dash when there is nothing to divide by. */
export function errorRateLabel(errors: number | null, lines: number | null): string {
  if (errors === null || lines === null || lines <= 0) return "—";
  const percent = (errors / lines) * 100;
  if (percent === 0) return "0%";
  return `${percent < 10 ? percent.toFixed(1) : Math.round(percent)}%`;
}

const HEALTH_RANK: Record<IngestHealth, number> = { stale: 0, quiet: 1, receiving: 2 };

/**
 * What needs looking at goes first: services with open anomalies, then the ones
 * that have stopped talking (a stale service is a problem even with no anomaly),
 * then everything else, quietest last. Ties keep the name order.
 */
export function sortServices(rows: ServiceRow[], now: Date): ServiceRow[] {
  return [...rows].sort((a, b) => {
    if ((b.openAnomalies > 0 ? 1 : 0) !== (a.openAnomalies > 0 ? 1 : 0)) return b.openAnomalies > 0 ? 1 : -1;
    const byHealth = HEALTH_RANK[ingestHealth(a.lastLogAt, now)] - HEALTH_RANK[ingestHealth(b.lastLogAt, now)];
    return byHealth !== 0 ? byHealth : a.service.localeCompare(b.service);
  });
}
