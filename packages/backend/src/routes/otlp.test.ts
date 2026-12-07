import { logEntrySchema } from "@obs/shared";
import { describe, expect, it } from "vitest";
import { levelForSeverity, otlpLogsToEntries } from "./otlp";

const request = {
  resourceLogs: [
    {
      resource: { attributes: [{ key: "service.name", value: { stringValue: "orders-api" } }] },
      scopeLogs: [
        {
          logRecords: [
            {
              timeUnixNano: "1764000000000000000",
              severityNumber: 17,
              body: { stringValue: "null price for sku 42" },
              attributes: [
                { key: "http.route", value: { stringValue: "/orders/:id" } },
                { key: "http.request.method", value: { stringValue: "POST" } },
                { key: "attempt", value: { intValue: "3" } },
              ],
            },
            { observedTimeUnixNano: "1764000000001000000", body: { kvlistValue: { values: [] } } },
          ],
        },
      ],
    },
  ],
};

describe("otlpLogsToEntries", () => {
  it("maps service, time, level, message and metadata, and passes the ingest schema", () => {
    const [first, second] = otlpLogsToEntries(request)!;
    expect(first).toEqual({
      timestamp: 1764000000000,
      service: "orders-api",
      level: "error",
      message: "null price for sku 42",
      metadata: { "http.route": "/orders/:id", "http.request.method": "POST", attempt: 3, endpoint: "/orders/:id", method: "POST" },
    });
    expect(logEntrySchema.safeParse(first).success).toBe(true);
    // observed time is the fallback; a non-string body is stringified
    expect(second).toMatchObject({ timestamp: 1764000000001, level: "info", message: "{}" });
  });

  it("returns null for a body that is not an OTLP logs request", () => {
    expect(otlpLogsToEntries({ entries: [] })).toBeNull();
    expect(otlpLogsToEntries(null)).toBeNull();
  });

  it("leaves a missing service and time for the schema to reject, rather than inventing them", () => {
    const [entry] = otlpLogsToEntries({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ body: { stringValue: "x" } }] }] }] })!;
    expect(logEntrySchema.safeParse(entry).success).toBe(false);
  });
});

describe("levelForSeverity", () => {
  it("follows the OTel severity ranges", () => {
    expect([0, 5, 9, 13, 17, 21, 24].map(levelForSeverity)).toEqual(["info", "info", "info", "warn", "error", "fatal", "fatal"]);
  });
});
