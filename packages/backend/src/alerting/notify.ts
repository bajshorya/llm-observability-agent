/**
 * Alerting — persistence and delivery.
 *
 * WHAT THIS FILE DOES
 * Finds recent anomalies that deserve an alert, sends each to every configured
 * channel at most once, and records every attempt in `alerts`. The decisions
 * themselves are in `alerts.ts`, which is pure.
 *
 * CHANNELS
 * `SLACK_WEBHOOK_URL` and `ALERT_WEBHOOK_URL`, either or both. With neither set
 * the channel is `console`: the alert is printed and recorded, so the loop can
 * be watched working before anyone has created a webhook.
 *
 * IDEMPOTENT BY CONSTRUCTION
 * A successful row for (anomaly, reason, channel) means never again. That is
 * what lets `pnpm watch` call this every thirty seconds — and lets a sustained
 * incident, which extends the same anomaly row on every tick, page once.
 *
 * A BOUNDED LOOKBACK
 * Only anomalies detected in the last `maxAgeMinutes` are considered. Without
 * it, adding a Slack webhook to a database with a month of history would post
 * a month of incidents in one go. An alert about something six hours old is a
 * report, and the dashboard is the place for reports.
 *
 * PROJECTS
 * One pass covers every project in the database (the worker serves them all),
 * or one project with `projectId`. Each alert row carries its anomaly's
 * project, and the correlation and previous-attempt reads keep only rows of
 * that same project, so one tenant's history can never suppress or annotate
 * another's page. Every project is sent to the same configured targets for
 * now; per-project targets arrive with the control database (Phase 4).
 *
 * NO MODEL CALLS
 * Alerting reads what earlier stages wrote. It never classifies, so it never
 * spends quota — an unclassified anomaly simply has not earned an incident
 * alert yet.
 */

import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { db } from "../db/client";
import { alerts, anomalies, correlations } from "../db/schema";
import { env } from "../env";
import {
  alertReasonsFor,
  buildAlertMessage,
  shouldAttempt,
  requestFor,
  type AlertChannel,
  type AlertCorrelation,
  type AlertMessage,
  type AlertReason,
  type AlertTarget,
  type AttemptRecord,
} from "./alerts";

const SEND_TIMEOUT_MS = 10_000;

const RESEND_URL = "https://api.resend.com/emails";

/**
 * Every configured channel, the same for every project until per-project
 * targets exist (Phase 4). With none configured, alerts print to stdout so a
 * first run still shows what would have paged someone.
 */
export function configuredTargets(): AlertTarget[] {
  const targets: AlertTarget[] = [];
  if (env.SLACK_WEBHOOK_URL) targets.push({ channel: "slack", url: env.SLACK_WEBHOOK_URL });
  if (env.DISCORD_WEBHOOK_URL) targets.push({ channel: "discord", url: env.DISCORD_WEBHOOK_URL });
  if (env.ALERT_WEBHOOK_URL) {
    targets.push({ channel: "webhook", url: env.ALERT_WEBHOOK_URL, secret: env.ALERT_WEBHOOK_SECRET });
  }
  if (env.RESEND_API_KEY && env.EMAIL_FROM && env.EMAIL_TO) {
    targets.push({
      channel: "email",
      url: RESEND_URL,
      email: { apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM, to: env.EMAIL_TO },
    });
  }
  if (targets.length === 0) targets.push({ channel: "console", url: null });
  return targets;
}

export interface AlertOutcome {
  anomalyId: string;
  reason: AlertReason;
  channel: AlertChannel;
  status: "sent" | "failed" | "dry-run";
  message: AlertMessage;
  error?: string;
}

export interface SendAlertsOptions {
  /** Print what would be sent; send and record nothing. */
  dryRun?: boolean;
  maxAgeMinutes?: number;
  now?: Date;
  targets?: AlertTarget[];
  /** Only this project's anomalies. Omitted: every project (the worker's pass). */
  projectId?: number;
}

export async function deliver(
  target: AlertTarget,
  message: AlertMessage,
  fetchImpl: typeof fetch = fetch,
  now: Date = new Date(),
): Promise<void> {
  if (target.channel === "console" || target.url === null) {
    console.log(`\n[alert] ${message.title}\n${message.text}\n`);
    return;
  }

  const request = requestFor(target, message, now);
  const response = await fetchImpl(request.url, {
    method: "POST",
    headers: request.headers,
    body: request.body,
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });

  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 200);
    throw new Error(`HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
  }
}

export async function sendPendingAlerts(options: SendAlertsOptions = {}): Promise<AlertOutcome[]> {
  const now = options.now ?? new Date();
  const maxAgeMinutes = options.maxAgeMinutes ?? 360;
  const targets = options.targets ?? configuredTargets();
  const since = new Date(now.getTime() - maxAgeMinutes * 60_000);

  const recent = await db
    .select({
      id: anomalies.id,
      projectId: anomalies.projectId,
      service: anomalies.service,
      windowStart: anomalies.windowStart,
      windowEnd: anomalies.windowEnd,
      triggers: anomalies.triggers,
      severity: anomalies.severity,
      summary: anomalies.summary,
      isRealIncident: anomalies.isRealIncident,
      injectionSuspected: anomalies.injectionSuspected,
      injectionEvidence: anomalies.injectionEvidence,
    })
    .from(anomalies)
    // instance-wide unless `projectId` is given: one alert pass serves every project.
    .where(
      options.projectId === undefined
        ? gte(anomalies.detectedAt, since)
        : and(eq(anomalies.projectId, options.projectId), gte(anomalies.detectedAt, since)),
    )
    .orderBy(anomalies.detectedAt);

  const policy = { minSeverity: env.ALERT_MIN_SEVERITY };
  const due = recent
    .map((anomaly) => ({ anomaly, reasons: alertReasonsFor(anomaly, policy) }))
    .filter((entry) => entry.reasons.length > 0);
  if (due.length === 0) return [];

  const ids = due.map((entry) => entry.anomaly.id);
  // Child rows count only when they share their anomaly's project. Ids are
  // unique, so this never drops a real row; it keeps each read safe on its own.
  const projectOf = new Map(due.map((entry) => [entry.anomaly.id, entry.anomaly.projectId]));
  const sameProject = (row: { anomalyId: string; projectId: number }) => projectOf.get(row.anomalyId) === row.projectId;

  const attemptRows = await db
    .select({
      anomalyId: alerts.anomalyId,
      projectId: alerts.projectId,
      reason: alerts.reason,
      channel: alerts.channel,
      succeeded: alerts.succeeded,
    })
    .from(alerts)
    .where(inArray(alerts.anomalyId, ids));

  const attempts = new Map<string, AttemptRecord[]>();
  for (const row of attemptRows.filter(sameProject)) {
    const key = `${row.anomalyId}|${row.reason}|${row.channel}`;
    attempts.set(key, [...(attempts.get(key) ?? []), { succeeded: row.succeeded }]);
  }

  // Newest correlation per anomaly, so an alert that goes out late can say
  // which commit was blamed. Most incident alerts go before correlation runs.
  const correlationRows = await db
    .select({
      anomalyId: correlations.anomalyId,
      projectId: correlations.projectId,
      suspectedCommitSha: correlations.suspectedCommitSha,
      confidence: correlations.confidence,
    })
    .from(correlations)
    .where(inArray(correlations.anomalyId, ids))
    .orderBy(desc(correlations.createdAt));
  const correlationFor = new Map<string, AlertCorrelation>();
  for (const row of correlationRows.filter(sameProject)) {
    if (!correlationFor.has(row.anomalyId)) {
      correlationFor.set(row.anomalyId, { suspectedCommitSha: row.suspectedCommitSha, confidence: row.confidence });
    }
  }

  const outcomes: AlertOutcome[] = [];

  for (const { anomaly, reasons } of due) {
    for (const reason of reasons) {
      const message = buildAlertMessage(anomaly, reason, {
        dashboardUrl: env.DASHBOARD_URL,
        correlation: correlationFor.get(anomaly.id) ?? null,
      });

      for (const target of targets) {
        const key = `${anomaly.id}|${reason}|${target.channel}`;
        if (!shouldAttempt(attempts.get(key) ?? [])) continue;

        if (options.dryRun) {
          outcomes.push({ anomalyId: anomaly.id, reason, channel: target.channel, status: "dry-run", message });
          continue;
        }

        try {
          await deliver(target, message);
          await db.insert(alerts).values({
            projectId: anomaly.projectId,
            anomalyId: anomaly.id,
            reason,
            channel: target.channel,
            succeeded: true,
          });
          outcomes.push({ anomalyId: anomaly.id, reason, channel: target.channel, status: "sent", message });
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error);
          await db.insert(alerts).values({
            projectId: anomaly.projectId,
            anomalyId: anomaly.id,
            reason,
            channel: target.channel,
            succeeded: false,
            error: text,
          });
          outcomes.push({
            anomalyId: anomaly.id,
            reason,
            channel: target.channel,
            status: "failed",
            message,
            error: text,
          });
        }
      }
    }
  }

  return outcomes;
}
