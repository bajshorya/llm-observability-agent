/**
 * A winston transport that ships every log through an `ObsClient`.
 *
 *   import winston from "winston";
 *   const logger = winston.createLogger({
 *     transports: [new winston.transports.Console(), new ObsWinstonTransport(obs)],
 *   });
 *
 * No dependency on winston or winston-transport: winston accepts any
 * object-mode stream that has a `log(info, callback)` method, and this is one.
 * It always calls back, never throws, and ignores winston's level filtering
 * (the logger's own `level` already ran).
 *
 * Mapping: error, warn and info keep their level; `crit`, `alert` and `emerg`
 * become fatal; `http` and `notice` become info; `verbose`, `debug` and `silly`
 * are not sent, the volume that would swamp per-minute statistics. The message
 * is `message`; a `stack` string becomes metadata `stack`; `timestamp` (added by
 * `format.timestamp()`) is dropped because the client stamps its own; every
 * other field is metadata.
 */

import { Writable } from "node:stream";
import type { LogLevel, LogMetadata } from "@obs/shared";
import type { ObsClient } from "./client";

const LEVELS: Record<string, LogLevel> = {
  emerg: "fatal",
  alert: "fatal",
  crit: "fatal",
  error: "error",
  err: "error",
  warn: "warn",
  warning: "warn",
  notice: "info",
  info: "info",
  http: "info",
};

export function levelForWinston(level: string): LogLevel | null {
  return LEVELS[level] ?? null;
}

export class ObsWinstonTransport extends Writable {
  constructor(private readonly obs: ObsClient) {
    super({ objectMode: true });
  }

  log(info: Record<string, unknown>, callback: () => void): void {
    try {
      const level = levelForWinston(String(info["level"]));
      if (level !== null) {
        const message = info["message"];
        const metadata: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(info)) {
          if (key !== "level" && key !== "message" && key !== "timestamp") metadata[key] = value;
        }
        this.obs.log(
          level,
          typeof message === "string" && message !== "" ? message : JSON.stringify(message ?? "(no message)"),
          metadata as LogMetadata,
        );
      }
    } catch {
      // Never throw into the host's logging call.
    }
    callback();
  }

  override _write(info: Record<string, unknown>, _encoding: string, callback: () => void): void {
    this.log(info, callback);
  }
}
