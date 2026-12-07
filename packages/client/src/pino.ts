/**
 * A pino destination that ships every log line through an `ObsClient`.
 *
 *   import pino from "pino";
 *   const logger = pino({}, obsPinoStream(obs));
 *   // or alongside stdout:
 *   const logger = pino({}, pino.multistream([{ stream: process.stdout }, { stream: obsPinoStream(obs) }]));
 *
 * No dependency on pino: a destination is any object with `write(line)`, and
 * pino writes one JSON line per log. Never throws, because a logging call must
 * not take down the request that made it; a line that is not JSON is dropped.
 *
 * Mapping: level 60/50/40/30 become fatal/error/warn/info; `msg` is the
 * message (an error's message when there is none); an `err` or `error` object
 * becomes `errorType` and `stack`; pino's own bookkeeping (`pid`, `hostname`,
 * `time`, `level`, `v`) is dropped and every other field is kept as metadata.
 * Below `minLevel` (default 30, info) lines are not sent: debug and trace are
 * the volume that would swamp the per-minute statistics.
 *
 * shortcut: the timestamp is when this stream receives the line, not pino's
 * `time`, which differs only if the destination is buffered; upgrade if a
 * buffering transport sits in front.
 */

import type { LogLevel, LogMetadata } from "@obs/shared";
import type { ObsClient } from "./client";

const BOOKKEEPING = new Set(["level", "time", "msg", "pid", "hostname", "v", "err", "error"]);

function levelFor(pinoLevel: number): LogLevel | null {
  if (pinoLevel >= 60) return "fatal";
  if (pinoLevel >= 50) return "error";
  if (pinoLevel >= 40) return "warn";
  if (pinoLevel >= 30) return "info";
  return null;
}

export interface ParsedLog {
  level: LogLevel;
  message: string;
  metadata: LogMetadata;
}

/** One pino JSON line to a log entry, or null when it should not be sent. */
export function parsePinoLine(line: string, minLevel = 30): ParsedLog | null {
  let record: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(line);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    record = parsed as Record<string, unknown>;
  } catch {
    return null;
  }

  const pinoLevel = typeof record["level"] === "number" ? record["level"] : 30;
  const level = pinoLevel >= minLevel ? levelFor(pinoLevel) : null;
  if (level === null) return null;

  const error = [record["err"], record["error"]].find(
    (candidate): candidate is Record<string, unknown> => typeof candidate === "object" && candidate !== null,
  );
  const msg = typeof record["msg"] === "string" && record["msg"] !== "" ? record["msg"] : undefined;
  const errorMessage = typeof error?.["message"] === "string" ? error["message"] : undefined;

  const metadata: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (!BOOKKEEPING.has(key)) metadata[key] = value;
  }
  if (typeof error?.["type"] === "string") metadata["errorType"] = error["type"];
  if (typeof error?.["stack"] === "string") metadata["stack"] = error["stack"];

  return { level, message: msg ?? errorMessage ?? "(no message)", metadata: metadata as LogMetadata };
}

export function obsPinoStream(obs: ObsClient, options: { minLevel?: number } = {}): { write(line: string): void } {
  return {
    write(line: string) {
      try {
        const log = parsePinoLine(line, options.minLevel);
        if (log) obs.log(log.level, log.message, log.metadata);
      } catch {
        // Never throw into the host's logging call.
      }
    },
  };
}
