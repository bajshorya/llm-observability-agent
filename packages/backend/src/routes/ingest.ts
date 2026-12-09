/**
 * `POST /ingest` — the one write path into the system.
 *
 * WHAT THIS FILE DOES
 * Accepts a batch of structured log entries, validates each one, computes an
 * error signature where applicable, and inserts. That is the whole endpoint.
 *
 * WHY IT IS DELIBERATELY DUMB
 * This sits in the hot path of every monitored service. No detection, no
 * enrichment, no branching on content — the only things it is allowed to be are
 * correct and fast. Everything analytical happens later, in a command, reading
 * from the table this fills.
 *
 * PARTIAL SUCCESS, AND WHY
 * The envelope is validated first (an array of 1..1000 unknowns); a malformed
 * envelope is a 400. Then each entry is validated INDIVIDUALLY. One bad entry
 * in a batch of 500 must not cost the other 499 — a monitored service should
 * not lose a minute of telemetry because one log line had a malformed
 * timestamp. Rejected entries are reported by index with a reason, capped at 20
 * so the response stays bounded.
 *
 *   202 Accepted   everything went in
 *   207 Multi-Status  some entries were rejected; the rest were stored
 *   400 Bad Request   every entry was rejected (body still lists why)
 *
 * THE ONE DELIBERATE EXCEPTION TO "JUST PERSIST"
 * `normalizeErrorSignature` runs here, at write time, for warn/error/fatal
 * entries. Strictly that is a hair more than validate-and-store, and it is
 * justified: it is a pure O(1) string transform, and precomputing it turns the
 * new-error-signature detector into an indexed lookup instead of a regex pass
 * over millions of rows at query time. Doing it at read time would move real
 * cost into the detection path to save nothing here.
 *
 * TIMESTAMPS FROM THE FUTURE ARE REJECTED
 * More than MAX_FUTURE_SKEW_MS ahead of this server's clock is a per-entry
 * rejection. This is not tidiness. Detection anchors its window to the newest
 * rollup ANYWHERE, so one line stamped next year — a client sending epoch
 * microseconds is enough — would move every service's window into an empty
 * future and blind all detection until the wall clock caught up. The same line
 * would also make its service impossible to see go silent, because its "last
 * seen" would be ahead of now. Five minutes absorbs ordinary clock skew.
 *
 * INVISIBLE CHARACTERS ARE REMOVED
 * Unicode tags, zero-width and bidi controls, and C0/C1 controls are stripped
 * from the message and metadata strings before storage, so a model, a person
 * and the injection guard all read the same text. @obs/shared/sanitize.ts.
 *
 * RETRIES ARE NOT DOUBLE-COUNTED
 * With an `Idempotency-Key` header, a repeat of a batch already stored gets
 * the original response back and inserts nothing. Without it, a client that
 * retried after a lost response stored every line twice — and doubled error
 * lines are what the error-rate detector fires on. routes/idempotency.ts.
 *
 * AUTHENTICATION
 * When `INGEST_API_KEY` is set, a request without `Authorization: Bearer <key>`
 * is a 401 from an `onRequest` hook, before the body is even read. Unset, ingest is open. routes/auth.ts.
 *
 * PROJECTS
 * The same hook decides which project the request writes to, from the
 * credential and never from the body, and sets `request.projectId`. Every row
 * stored carries it, and idempotency keys are namespaced by it. Self-hosted,
 * that is always project 1 (`ingestProjectFor` in routes/auth.ts); the hosted
 * phase swaps in a key lookup there and nothing here changes. The project is
 * never written into the service name or the message.
 *
 * Inserts are chunked at 250 rows to stay well under SQLite's bound-parameter
 * limit per statement.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  hasErrorSignature,
  logEntrySchema,
  MAX_BATCH_SIZE,
  normalizeErrorSignature,
  stripInvisible,
  type IngestResult,
  type LogMetadata,
} from "@obs/shared";
import { db } from "../db/client";
import { logs, type NewLogRow } from "../db/schema";
import { env } from "../env";
import { ingestProjectFor } from "./auth";
import { otlpLogsToEntries } from "./otlp";
import { IdempotencyCache, idempotencyCacheKey, isValidIdempotencyKey } from "./idempotency";

declare module "fastify" {
  interface FastifyRequest {
    /** Set by `requireKey` from the credential; read by every write route. */
    projectId: number;
  }
}
import { batchStatus } from "./batch-status";

/** How far ahead of this server's clock a timestamp may be. See the header. */
export const MAX_FUTURE_SKEW_MS = 5 * 60_000;

/** SQLite caps bound parameters per statement; chunk to stay well under it. */
const INSERT_CHUNK_SIZE = 250;
/** Cap on how many rejection reasons we echo back — enough to debug, not enough to abuse. */
const MAX_REPORTED_ERRORS = 20;

/** Outer envelope only. Entries are validated one at a time, below. */
const envelopeSchema = z.object({
  entries: z.array(z.unknown()).min(1).max(MAX_BATCH_SIZE),
});

/**
 * Invisible and control characters out of every string a reader will see:
 * the message, and each top-level string in metadata. @obs/shared/sanitize.ts
 * has the reasoning — in short, text a model reads but a person cannot see is
 * an injection channel.
 */
function sanitizeMetadata(metadata: LogMetadata): LogMetadata {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    clean[key] = typeof value === "string" ? stripInvisible(value) : value;
  }
  return clean as LogMetadata;
}

function describeIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "invalid entry";
  const path = issue.path.join(".");
  return path ? `${path}: ${issue.message}` : issue.message;
}

/**
 * `onRequest`, not the handler: it runs before Fastify reads and parses the
 * body, so an unauthenticated client cannot make the server parse up to
 * 16 MB of JSON just to be told no. It also resolves the request's project
 * from the same credential, so no handler can run without one.
 */
export const requireKey = async (request: FastifyRequest, reply: FastifyReply) => {
  const projectId = ingestProjectFor(request.headers.authorization, env.INGEST_API_KEY);
  if (projectId === null) {
    return reply.code(401).send({
      error: "unauthorized",
      message: "This endpoint requires Authorization: Bearer <INGEST_API_KEY>.",
    });
  }
  request.projectId = projectId;
};

/**
 * Validates, sanitises and stores raw entries into one project; shared by
 * `/ingest` and OTLP `/v1/logs`. Exported so a test can write two projects'
 * traffic without HTTP. `projectId` must come from the credential.
 */
export async function storeEntries(projectId: number, entries: unknown[]): Promise<IngestResult> {
  const latestAllowed = Date.now() + MAX_FUTURE_SKEW_MS;
  const rows: NewLogRow[] = [];
  const errors: IngestResult["errors"] = [];

  /**
   * Partial success on purpose. One malformed entry in a batch of 500
   * should not cost us the other 499 — we take what is valid and report
   * precisely what was not.
   */
  entries.forEach((raw, index) => {
    const parsed = logEntrySchema.safeParse(raw);

    if (!parsed.success) {
      if (errors.length < MAX_REPORTED_ERRORS) {
        errors.push({ index, reason: describeIssue(parsed.error) });
      }
      return;
    }

    const entry = parsed.data;
    if (entry.timestamp.getTime() > latestAllowed) {
      if (errors.length < MAX_REPORTED_ERRORS) {
        errors.push({
          index,
          reason: "timestamp: more than 5 minutes in the future — check the sender's clock and units",
        });
      }
      return;
    }

    const message = stripInvisible(entry.message);
    if (message.trim() === "") {
      if (errors.length < MAX_REPORTED_ERRORS) {
        errors.push({ index, reason: "message: nothing visible left once control characters are removed" });
      }
      return;
    }

    rows.push({
      projectId,
      timestamp: entry.timestamp,
      service: entry.service,
      level: entry.level,
      message,
      errorSignature: hasErrorSignature(entry.level) ? normalizeErrorSignature(message) : null,
      metadata: sanitizeMetadata(entry.metadata),
    });
  });

  if (rows.length > 0) {
    for (let i = 0; i < rows.length; i += INSERT_CHUNK_SIZE) {
      await db.insert(logs).values(rows.slice(i, i + INSERT_CHUNK_SIZE));
    }
  }

  const rejected = entries.length - rows.length;
  return { accepted: rows.length, rejected, errors };
}

export function registerIngestRoute(app: FastifyInstance): void {
  const seen = new IdempotencyCache();

  app.post("/ingest", { onRequest: requireKey }, async (request, reply) => {
    const rawKey = request.headers["idempotency-key"];
    const key = typeof rawKey === "string" ? rawKey.trim() : null;
    if (key !== null && !isValidIdempotencyKey(key)) {
      return reply.code(400).send({
        error: "invalid_idempotency_key",
        message: "Idempotency-Key must be 16-128 characters of letters, digits, '-' or '_'.",
      });
    }
    // Namespaced, so one project's key never replays another project's response.
    const cacheKey = key === null ? null : idempotencyCacheKey(request.projectId, key);
    if (cacheKey !== null) {
      const previous = seen.get(cacheKey, Date.now());
      if (previous) {
        return reply.code(previous.status).header("idempotent-replay", "true").send(previous.body);
      }
    }

    const envelope = envelopeSchema.safeParse(request.body);

    if (!envelope.success) {
      return reply.code(400).send({
        error: "invalid_batch",
        message: describeIssue(envelope.error),
      });
    }

    const result = await storeEntries(request.projectId, envelope.data.entries);

    // 207: some did not make it. 400: none did (a 2xx would hide a wholly bad batch).
    const status = batchStatus(result.accepted, result.rejected);
    if (cacheKey !== null) seen.set(cacheKey, { status, body: result }, Date.now());
    return reply.code(status).send(result);
  });

  /**
   * OTLP/HTTP JSON logs, so any OpenTelemetry-instrumented service can ship
   * here with no code change. Same key check and the same per-entry
   * validation as `/ingest` (translation only, see otlp.ts). Replies in OTLP's
   * own shape: `{}` on success, `partialSuccess` when entries were rejected.
   * No idempotency cache: OTLP exporters do not send an Idempotency-Key.
   */
  app.post("/v1/logs", { onRequest: requireKey }, async (request, reply) => {
    const entries = otlpLogsToEntries(request.body);
    if (entries === null) {
      return reply.code(400).send({
        error: "invalid_otlp_request",
        message: "Expected an OTLP/HTTP JSON body with a resourceLogs array (set the exporter protocol to http/json).",
      });
    }
    if (entries.length === 0) return reply.code(200).send({});

    const result = await storeEntries(request.projectId, entries);
    if (result.rejected === 0) return reply.code(200).send({});
    return reply.code(200).send({
      partialSuccess: {
        rejectedLogRecords: result.rejected,
        errorMessage: result.errors.map((e) => `#${e.index} ${e.reason}`).join("; "),
      },
    });
  });
}
