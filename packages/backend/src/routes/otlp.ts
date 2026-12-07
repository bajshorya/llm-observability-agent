/**
 * OTLP/HTTP JSON logs → this system's log entries. Pure: no database, clock or
 * network.
 *
 * Why it exists: any service already instrumented with OpenTelemetry (Python,
 * Go, Java, .NET, or the Collector) can ship logs here by pointing its
 * exporter at `POST /v1/logs`, with no code change. The output is the same
 * unvalidated entry shape `/ingest` accepts, and it goes through the same
 * Zod schema, sanitising and bounds there. This file only translates.
 *
 * Mapping (OTel logs data model):
 *   service    resource attribute `service.name`
 *   timestamp  `timeUnixNano`, else `observedTimeUnixNano` (ns → ms)
 *   level      `severityNumber`: 13–16 warn, 17–20 error, 21–24 fatal, else info
 *   message    `body`, stringified if it is not a string
 *   metadata   record attributes; `http.route` and `http.request.method`
 *              fill the known `endpoint` and `method` fields
 *
 * Not supported: protobuf (`application/x-protobuf`). Fastify answers 415
 * for it, which tells the exporter to switch to `http/json`.
 */

type AnyValue = {
  stringValue?: string;
  boolValue?: boolean;
  intValue?: string | number;
  doubleValue?: number;
  arrayValue?: { values?: AnyValue[] };
  kvlistValue?: { values?: KeyValue[] };
  bytesValue?: string;
};
type KeyValue = { key?: string; value?: AnyValue };

function plain(value: AnyValue | undefined): unknown {
  if (!value || typeof value !== "object") return undefined;
  if (value.stringValue !== undefined) return value.stringValue;
  if (value.boolValue !== undefined) return value.boolValue;
  if (value.intValue !== undefined) return Number(value.intValue);
  if (value.doubleValue !== undefined) return value.doubleValue;
  if (value.arrayValue) return (value.arrayValue.values ?? []).map(plain);
  if (value.kvlistValue) return toRecord(value.kvlistValue.values);
  if (value.bytesValue !== undefined) return value.bytesValue;
  return undefined;
}

function toRecord(attributes: KeyValue[] | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const kv of Array.isArray(attributes) ? attributes : []) {
    if (typeof kv?.key === "string") out[kv.key] = plain(kv.value);
  }
  return out;
}

/** OTLP sends uint64 nanoseconds as a decimal string in JSON. 0 means unknown. */
function nanosToMillis(value: unknown): number | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  try {
    const ms = Number(BigInt(String(value)) / 1_000_000n);
    return ms > 0 ? ms : undefined;
  } catch {
    return undefined;
  }
}

export function levelForSeverity(severityNumber: unknown): "info" | "warn" | "error" | "fatal" {
  const n = typeof severityNumber === "number" ? severityNumber : 0;
  if (n >= 21) return "fatal";
  if (n >= 17) return "error";
  if (n >= 13) return "warn";
  // shortcut: trace/debug (1–8) count as info; drop them at the exporter if they swamp volume stats.
  return "info";
}

/**
 * Flattens an ExportLogsServiceRequest into entry-shaped objects. Returns
 * null when the body is not an OTLP logs request at all.
 */
export function otlpLogsToEntries(body: unknown): unknown[] | null {
  const resourceLogs = (body as { resourceLogs?: unknown })?.resourceLogs;
  if (!Array.isArray(resourceLogs)) return null;

  const entries: unknown[] = [];
  for (const rl of resourceLogs) {
    const resource = toRecord(rl?.resource?.attributes);
    const service = resource["service.name"];
    for (const sl of Array.isArray(rl?.scopeLogs) ? rl.scopeLogs : []) {
      for (const record of Array.isArray(sl?.logRecords) ? sl.logRecords : []) {
        const attributes = toRecord(record?.attributes);
        const body = plain(record?.body);
        const metadata: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(attributes)) {
          if (value === undefined) continue;
          metadata[key] =
            typeof value === "object" && value !== null ? JSON.stringify(value) : value;
        }
        if (typeof attributes["http.route"] === "string") metadata.endpoint = attributes["http.route"];
        if (typeof attributes["http.request.method"] === "string") {
          metadata.method = attributes["http.request.method"];
        }
        entries.push({
          timestamp: nanosToMillis(record?.timeUnixNano) ?? nanosToMillis(record?.observedTimeUnixNano),
          service,
          level: levelForSeverity(record?.severityNumber),
          message: typeof body === "string" ? body : body === undefined ? "" : JSON.stringify(body),
          metadata,
        });
      }
    }
  }
  return entries;
}
