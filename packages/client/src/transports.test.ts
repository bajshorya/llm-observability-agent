/**
 * The pino and winston adapters, driven by the real libraries and a real
 * client over a fake fetch, so every entry has passed the client's own
 * validation before it is asserted on.
 */

import pino from "pino";
import winston from "winston";
import { describe, expect, it, vi } from "vitest";
import { createObsClient } from "./client";
import { obsPinoStream, parsePinoLine } from "./pino";
import { levelForWinston, ObsWinstonTransport } from "./winston";

function harness() {
  const sent: Array<Record<string, unknown>> = [];
  const errors: string[] = [];
  const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { entries: Array<Record<string, unknown>> };
    sent.push(...body.entries);
    return new Response(JSON.stringify({ accepted: body.entries.length, rejected: 0, errors: [] }), { status: 202 });
  }) as unknown as typeof fetch;
  const obs = createObsClient({
    url: "http://ingest.test/ingest",
    service: "orders-api",
    fetch: fetchImpl,
    flushIntervalMs: 60_000,
    onError: (error) => errors.push(error.message),
  });
  return { obs, sent, errors };
}

describe("pino", () => {
  it("ships info, warn, error and fatal with the right levels and drops debug", async () => {
    const { obs, sent, errors } = harness();
    const logger = pino({ level: "trace" }, obsPinoStream(obs));
    logger.debug("noise");
    logger.info({ orderId: 42 }, "order created");
    logger.warn("slow query");
    logger.error("payment failed");
    logger.fatal("out of memory");
    await obs.flush();

    expect(sent.map((e) => [e["level"], e["message"]])).toEqual([
      ["info", "order created"],
      ["warn", "slow query"],
      ["error", "payment failed"],
      ["fatal", "out of memory"],
    ]);
    expect(sent[0]!["service"]).toBe("orders-api");
    expect(sent[0]!["metadata"]).toEqual({ orderId: 42 }); // no pid, hostname, time or level
    expect(errors).toEqual([]);
    await obs.close();
  });

  it("turns an Error into a message, errorType and stack", async () => {
    const { obs, sent } = harness();
    pino({}, obsPinoStream(obs)).error(new TypeError("price is null"));
    await obs.flush();
    expect(sent[0]).toMatchObject({ level: "error", message: "price is null", metadata: { errorType: "TypeError" } });
    expect(String((sent[0]!["metadata"] as Record<string, unknown>)["stack"])).toContain("TypeError: price is null");
    await obs.close();
  });

  it("respects minLevel, and never throws on junk", () => {
    expect(parsePinoLine('{"level":30,"msg":"x"}', 40)).toBeNull();
    expect(parsePinoLine('{"level":40,"msg":"x"}', 40)?.level).toBe("warn");
    expect(parsePinoLine('{"level":30}')?.message).toBe("(no message)");
    for (const junk of ["not json", "[1,2]", "null", ""]) expect(parsePinoLine(junk)).toBeNull();
    const { obs } = harness();
    expect(() => obsPinoStream(obs).write("not json")).not.toThrow();
  });
});

describe("winston", () => {
  it("is accepted by winston and ships levels, messages and metadata", async () => {
    const { obs, sent, errors } = harness();
    const logger = winston.createLogger({
      level: "silly",
      format: winston.format.combine(winston.format.timestamp(), winston.format.errors({ stack: true })),
      transports: [new ObsWinstonTransport(obs)],
    });
    logger.silly("noise");
    logger.verbose("noise");
    logger.http("GET /health");
    logger.info("order created", { orderId: 42 });
    logger.warn("slow query");
    logger.error(new Error("payment failed"));
    await new Promise((resolve) => setImmediate(resolve));
    await obs.flush();

    expect(sent.map((e) => [e["level"], e["message"]])).toEqual([
      ["info", "GET /health"],
      ["info", "order created"],
      ["warn", "slow query"],
      ["error", "payment failed"],
    ]);
    expect(sent[1]!["metadata"]).toEqual({ orderId: 42 }); // timestamp dropped
    expect(String((sent[3]!["metadata"] as Record<string, unknown>)["stack"])).toContain("payment failed");
    expect(errors).toEqual([]);
    await obs.close();
  });

  it("maps syslog and npm levels", () => {
    expect(["emerg", "crit", "error", "warning", "notice", "http", "debug", "silly"].map(levelForWinston)).toEqual([
      "fatal", "fatal", "error", "warn", "info", "info", null, null,
    ]);
  });
});
