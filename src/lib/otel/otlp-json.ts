/**
 * OTLP/HTTP JSON decoding — pure mapping from an OTLP `Export*ServiceRequest`
 * JSON payload to `otel_span` / `otel_log` row shapes.
 *
 * The wire format is the OTLP JSON encoding (proto3 JSON mapping with the
 * OTLP-specified exceptions: trace/span ids are lowercase hex, not base64).
 * Senders differ on two axes this module tolerates:
 *   - 64-bit nanos (`timeUnixNano`) arrive as decimal strings (spec) or
 *     numbers (older JS SDKs).
 *   - enums (`kind`, `status.code`, `severityNumber`) arrive as numbers
 *     (JS SDK) or `SPAN_KIND_*` / `STATUS_CODE_*` names (proto3 JSON).
 *
 * Decoding is lenient: malformed entries are skipped, never thrown on — a
 * telemetry sink that 400s a whole batch over one odd span just loses data.
 */
import type { OtelSpanEvent } from "@/lib/db/schema";

type SpanKind = "unspecified" | "internal" | "server" | "client" | "producer" | "consumer";
type StatusCode = "unset" | "ok" | "error";

export type OtelSpanRow = {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: SpanKind;
  service: string;
  scope: string | null;
  startedAt: Date;
  endedAt: Date;
  durationMs: number;
  statusCode: StatusCode;
  statusMessage: string | null;
  attributes: Record<string, unknown>;
  resourceAttributes: Record<string, unknown>;
  events: OtelSpanEvent[];
};

export type OtelLogRow = {
  ts: Date;
  severityNumber: number;
  severityText: string | null;
  body: string;
  traceId: string | null;
  spanId: string | null;
  service: string;
  scope: string | null;
  attributes: Record<string, unknown>;
  resourceAttributes: Record<string, unknown>;
};

const SERVICE_NAME_ATTR = "service.name";
const FALLBACK_SERVICE = "unknown";

// ---------------------------------------------------------------------------
// AnyValue / KeyValue decoding
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Decode an OTLP `AnyValue` wrapper into a plain JSON value. */
function decodeAnyValue(value: unknown): unknown {
  if (!isRecord(value)) return null;
  if (typeof value.stringValue === "string") return value.stringValue;
  if (typeof value.boolValue === "boolean") return value.boolValue;
  if ("intValue" in value) {
    // int64 — string on the wire per proto3 JSON, number from older JS SDKs.
    const n = Number(value.intValue);
    return Number.isFinite(n) ? n : String(value.intValue);
  }
  if ("doubleValue" in value) return Number(value.doubleValue);
  if (isRecord(value.arrayValue)) {
    return asArray(value.arrayValue.values).map(decodeAnyValue);
  }
  if (isRecord(value.kvlistValue)) {
    return decodeAttributes(value.kvlistValue.values);
  }
  if (typeof value.bytesValue === "string") return value.bytesValue; // keep base64
  return null;
}

/** Decode an OTLP `KeyValue[]` attribute list into a plain object. */
export function decodeAttributes(attributes: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const entry of asArray(attributes)) {
    if (!isRecord(entry) || typeof entry.key !== "string") continue;
    out[entry.key] = decodeAnyValue(entry.value);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Scalar field decoding
// ---------------------------------------------------------------------------

/** Convert a `timeUnixNano` (string or number) to a Date. Null when absent/invalid. */
function dateFromUnixNano(value: unknown): Date | null {
  const nanos = unixNanos(value);
  if (nanos === null) return null;
  return new Date(Number(nanos / 1_000_000n));
}

function unixNanos(value: unknown): bigint | null {
  try {
    if (typeof value === "string" && value.length > 0) return BigInt(value);
    if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.round(value));
  } catch {
    // fall through
  }
  return null;
}

const SPAN_KINDS: SpanKind[] = [
  "unspecified",
  "internal",
  "server",
  "client",
  "producer",
  "consumer",
];

function decodeKind(value: unknown): SpanKind {
  if (typeof value === "number") return SPAN_KINDS[value] ?? "unspecified";
  if (typeof value === "string") {
    const name = value.replace(/^SPAN_KIND_/, "").toLowerCase();
    return (SPAN_KINDS as string[]).includes(name) ? (name as SpanKind) : "unspecified";
  }
  return "unspecified";
}

const STATUS_CODES: StatusCode[] = ["unset", "ok", "error"];

function decodeStatusCode(value: unknown): StatusCode {
  if (typeof value === "number") return STATUS_CODES[value] ?? "unset";
  if (typeof value === "string") {
    const name = value.replace(/^STATUS_CODE_/, "").toLowerCase();
    return (STATUS_CODES as string[]).includes(name) ? (name as StatusCode) : "unset";
  }
  return "unset";
}

/** `SEVERITY_NUMBER_WARN` → 13, etc. Names map to the bucket's first slot. */
const SEVERITY_NAMES: Record<string, number> = {
  TRACE: 1,
  DEBUG: 5,
  INFO: 9,
  WARN: 13,
  ERROR: 17,
  FATAL: 21,
};

function decodeSeverityNumber(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const name = value.replace(/^SEVERITY_NUMBER_/, "").replace(/\d+$/, "");
    const base = SEVERITY_NAMES[name];
    if (base !== undefined) {
      const offset = Number(/(\d+)$/.exec(value)?.[1] ?? "0");
      return base + (offset > 0 ? offset - 1 : 0);
    }
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

/** Render an OTLP log `body` (AnyValue) as text for the `body` column. */
function decodeBody(value: unknown): string {
  const decoded = decodeAnyValue(value);
  if (typeof decoded === "string") return decoded;
  if (decoded === null) return "";
  return JSON.stringify(decoded);
}

function decodeEvents(value: unknown): OtelSpanEvent[] {
  const out: OtelSpanEvent[] = [];
  for (const entry of asArray(value)) {
    if (!isRecord(entry)) continue;
    out.push({
      time: dateFromUnixNano(entry.timeUnixNano)?.toISOString() ?? "",
      name: typeof entry.name === "string" ? entry.name : "",
      attributes: decodeAttributes(entry.attributes),
    });
  }
  return out;
}

/** Pull `service.name` out of a resource and return it + the remaining attrs. */
function decodeResource(resource: unknown): {
  service: string;
  resourceAttributes: Record<string, unknown>;
} {
  const attrs = isRecord(resource) ? decodeAttributes(resource.attributes) : {};
  const serviceName = attrs[SERVICE_NAME_ATTR];
  delete attrs[SERVICE_NAME_ATTR];
  return {
    service: typeof serviceName === "string" && serviceName ? serviceName : FALLBACK_SERVICE,
    resourceAttributes: attrs,
  };
}

function scopeName(scope: unknown): string | null {
  return isRecord(scope) && typeof scope.name === "string" && scope.name ? scope.name : null;
}

// The HTTP server instrumentation names spans after the bare method ("GET")
// when no route is known at span start, which makes the trace list unreadable.
// The route/path IS on the finished span's attributes, so resolve the display
// name at ingest.
const BARE_HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);

// `http.route` is most specific; `url.path` (stable semconv) and `http.target`
// (legacy, may carry a query string) are fallbacks.
const NAME_PATH_ATTRIBUTE_KEYS = ["http.route", "url.path", "http.target"] as const;

function resolveSpanName(name: string, attributes: Record<string, unknown>): string {
  if (!BARE_HTTP_METHODS.has(name)) return name;
  for (const key of NAME_PATH_ATTRIBUTE_KEYS) {
    const value = attributes[key];
    if (typeof value === "string" && value.startsWith("/")) {
      const path = value.split("?", 1)[0];
      return `${name} ${path}`;
    }
  }
  return name;
}

// ---------------------------------------------------------------------------
// Export-request mapping
// ---------------------------------------------------------------------------

/** Decode an `ExportTraceServiceRequest` JSON payload into span rows. */
export function spanRowsFromExport(payload: unknown): OtelSpanRow[] {
  const rows: OtelSpanRow[] = [];
  if (!isRecord(payload)) return rows;
  for (const resourceSpans of asArray(payload.resourceSpans)) {
    if (!isRecord(resourceSpans)) continue;
    const { service, resourceAttributes } = decodeResource(resourceSpans.resource);
    for (const scopeSpans of asArray(resourceSpans.scopeSpans)) {
      if (!isRecord(scopeSpans)) continue;
      const scope = scopeName(scopeSpans.scope);
      for (const span of asArray(scopeSpans.spans)) {
        if (!isRecord(span)) continue;
        if (typeof span.traceId !== "string" || span.traceId.length === 0) continue;
        if (typeof span.spanId !== "string" || span.spanId.length === 0) continue;
        const startNanos = unixNanos(span.startTimeUnixNano);
        const endNanos = unixNanos(span.endTimeUnixNano);
        const startedAt = dateFromUnixNano(span.startTimeUnixNano);
        const endedAt = dateFromUnixNano(span.endTimeUnixNano) ?? startedAt;
        if (!startedAt || !endedAt) continue;
        const status = isRecord(span.status) ? span.status : {};
        const attributes = decodeAttributes(span.attributes);
        rows.push({
          traceId: span.traceId.toLowerCase(),
          spanId: span.spanId.toLowerCase(),
          parentSpanId:
            typeof span.parentSpanId === "string" && span.parentSpanId.length > 0
              ? span.parentSpanId.toLowerCase()
              : null,
          name: resolveSpanName(typeof span.name === "string" ? span.name : "", attributes),
          kind: decodeKind(span.kind),
          service,
          scope,
          startedAt,
          endedAt,
          durationMs:
            startNanos !== null && endNanos !== null ? Number(endNanos - startNanos) / 1e6 : 0,
          statusCode: decodeStatusCode(status.code),
          statusMessage:
            typeof status.message === "string" && status.message ? status.message : null,
          attributes,
          resourceAttributes,
          events: decodeEvents(span.events),
        });
      }
    }
  }
  return rows;
}

/** Decode an `ExportLogsServiceRequest` JSON payload into log rows. */
export function logRowsFromExport(payload: unknown): OtelLogRow[] {
  const rows: OtelLogRow[] = [];
  if (!isRecord(payload)) return rows;
  for (const resourceLogs of asArray(payload.resourceLogs)) {
    if (!isRecord(resourceLogs)) continue;
    const { service, resourceAttributes } = decodeResource(resourceLogs.resource);
    for (const scopeLogs of asArray(resourceLogs.scopeLogs)) {
      if (!isRecord(scopeLogs)) continue;
      const scope = scopeName(scopeLogs.scope);
      for (const record of asArray(scopeLogs.logRecords)) {
        if (!isRecord(record)) continue;
        // `observedTimeUnixNano` is the fallback when the emitting SDK left
        // `timeUnixNano` unset (proto3 zero value).
        const timeNanos = unixNanos(record.timeUnixNano);
        const ts =
          timeNanos !== null && timeNanos !== 0n
            ? dateFromUnixNano(record.timeUnixNano)
            : dateFromUnixNano(record.observedTimeUnixNano);
        if (!ts || ts.getTime() === 0) continue;
        rows.push({
          ts,
          severityNumber: decodeSeverityNumber(record.severityNumber),
          severityText:
            typeof record.severityText === "string" && record.severityText
              ? record.severityText
              : null,
          body: decodeBody(record.body),
          traceId:
            typeof record.traceId === "string" && record.traceId.length > 0
              ? record.traceId.toLowerCase()
              : null,
          spanId:
            typeof record.spanId === "string" && record.spanId.length > 0
              ? record.spanId.toLowerCase()
              : null,
          service,
          scope,
          attributes: decodeAttributes(record.attributes),
          resourceAttributes,
        });
      }
    }
  }
  return rows;
}
