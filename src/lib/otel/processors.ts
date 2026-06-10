/**
 * Recursion guards for the built-in telemetry store.
 *
 * When this deployment's own OTLP exporters point at the in-app ingest routes
 * (`/api/otlp/v1/*`), handling an export request must not generate telemetry
 * of its own — each batch would mint new spans/logs, which trigger another
 * export, forever. Two guards close the loop:
 *
 *   1. `SelfIngestSpanFilterProcessor` drops the HTTP-server / framework spans
 *      for the ingest routes themselves. Those spans are started by the
 *      instrumentation *before* the route handler runs, so no in-handler
 *      suppression can reach them — they have to be filtered at export.
 *   2. Everything *inside* the handler runs under `suppressTracing(...)`
 *      (see `src/lib/otel/ingest.ts`), which kills child spans from any
 *      instrumentation. `SuppressedContextLogFilterProcessor` extends the
 *      same context flag to the log pipeline, so pino lines emitted while
 *      handling an ingest request are not exported either.
 */
import { isTracingSuppressed } from "@opentelemetry/core";
import type { Context } from "@opentelemetry/api";
import type { LogRecordProcessor, SdkLogRecord } from "@opentelemetry/sdk-logs";
import type { ReadableSpan, Span, SpanProcessor } from "@opentelemetry/sdk-trace-base";

export const OTLP_INGEST_PATH_PREFIX = "/api/otlp/";

// Across semconv versions the request path lands in different attributes;
// `http.route` / `next.route` cover the framework spans Next.js emits.
const PATH_ATTRIBUTE_KEYS = ["url.path", "http.target", "http.route", "next.route"] as const;

/** True when a span belongs to the handling of an OTLP ingest request. */
export function isSelfIngestSpan(span: ReadableSpan): boolean {
  for (const key of PATH_ATTRIBUTE_KEYS) {
    const value = span.attributes[key];
    if (typeof value === "string" && value.startsWith(OTLP_INGEST_PATH_PREFIX)) return true;
  }
  // Next.js framework spans ("POST /api/otlp/v1/traces", "executing api route
  // (app) /api/otlp/v1/traces/route", …) carry the path in the name only.
  return span.name.includes(OTLP_INGEST_PATH_PREFIX);
}

/** Wraps an export processor and drops the ingest routes' own request spans. */
export class SelfIngestSpanFilterProcessor implements SpanProcessor {
  constructor(private readonly inner: SpanProcessor) {}
  onStart(span: Span, parentContext: Context): void {
    this.inner.onStart(span, parentContext);
  }
  onEnd(span: ReadableSpan): void {
    if (isSelfIngestSpan(span)) return;
    this.inner.onEnd(span);
  }
  shutdown(): Promise<void> {
    return this.inner.shutdown();
  }
  forceFlush(): Promise<void> {
    return this.inner.forceFlush();
  }
}

/**
 * Wraps a log processor and drops records emitted under a suppressed tracing
 * context — the same `suppressTracing` flag the OTLP exporters set around
 * their own export calls and the ingest handler sets around its body.
 */
export class SuppressedContextLogFilterProcessor implements LogRecordProcessor {
  constructor(private readonly inner: LogRecordProcessor) {}
  onEmit(logRecord: SdkLogRecord, context?: Context): void {
    if (context && isTracingSuppressed(context)) return;
    this.inner.onEmit(logRecord, context);
  }
  shutdown(): Promise<void> {
    return this.inner.shutdown();
  }
  forceFlush(): Promise<void> {
    return this.inner.forceFlush();
  }
}
