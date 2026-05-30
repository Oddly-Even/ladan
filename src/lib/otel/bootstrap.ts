/**
 * OpenTelemetry SDK bootstrap.
 *
 * Imported by:
 *   - `instrumentation.ts` (Next.js auto-loads this on server start)
 *   - `src/workers/*.ts` (line-1 import so worker processes share the same
 *     instrumentation graph)
 *
 * Behavior:
 *   - When `OTEL_ENABLED !== "true"`, `register()` is a no-op. The
 *     `@opentelemetry/api` package falls back to its noop tracer, so any
 *     `trace.getActiveSpan()` / `tracer.startActiveSpan` call sites that
 *     are already wired in the codebase (Phase 1's `recordLlmUsage` reads
 *     the active span; AI SDK's `experimental_telemetry` emits spans into
 *     the global tracer provider) silently produce nothing. Zero overhead.
 *   - When enabled, registers a `NodeSDK` with:
 *       - HTTP/Undici/IORedis/Pino + co. via auto-instrumentations
 *         (fs + dns disabled to avoid span noise)
 *       - OTLP/HTTP exporters for traces / metrics / logs
 *       - Resource attributes: service.name, deployment.environment
 *
 * BullMQ:
 *   - We deliberately do not depend on a BullMQ-specific OTel
 *     instrumentation (the community one is unmaintained). Workers still
 *     get HTTP + ioredis + Pino spans via auto-instrumentations.
 *     Producer→worker trace propagation can be added later as a thin
 *     manual wrapper if dashboards demand it.
 */
import { diag, DiagConsoleLogger, DiagLogLevel } from "@opentelemetry/api";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-http";
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { BatchLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  ATTR_SERVICE_NAME,
  ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
} from "@opentelemetry/semantic-conventions/incubating";
import { LangfuseSpanProcessor, isDefaultExportSpan } from "@langfuse/otel";
import { redactAuditParams } from "../audit/redact";

let sdk: NodeSDK | null = null;

export function register(): void {
  if (sdk) return;
  if (process.env.OTEL_ENABLED !== "true") return;

  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? "http://localhost:4318";
  const headers = parseHeaders(process.env.OTEL_EXPORTER_OTLP_HEADERS);
  const serviceName = process.env.OTEL_SERVICE_NAME ?? "ladan";
  const environment = process.env.OTEL_DEPLOYMENT_ENVIRONMENT ?? "production";

  if (process.env.OTEL_DEBUG === "true") {
    diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.DEBUG);
  }

  // Plane-2 observability (Langfuse). Isolated to this file: all instrumentation
  // elsewhere stays vendor-neutral OTel. When Langfuse keys are present, traces
  // stream to Langfuse (its processor masks input/output/metadata client-side via
  // `redactAuditParams`, so PII never reaches ClickHouse); otherwise traces go to
  // the generic OTLP endpoint (e.g. Jaeger). Metrics/logs always use the endpoint.
  const langfuse = buildLangfuseProcessor(environment);

  sdk = new NodeSDK({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: serviceName,
      [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: environment,
    }),
    ...(langfuse
      ? { spanProcessors: [langfuse] }
      : { traceExporter: new OTLPTraceExporter({ url: `${endpoint}/v1/traces`, headers }) }),
    metricReader: new PeriodicExportingMetricReader({
      exporter: new OTLPMetricExporter({ url: `${endpoint}/v1/metrics`, headers }),
    }),
    logRecordProcessors: [
      new BatchLogRecordProcessor(new OTLPLogExporter({ url: `${endpoint}/v1/logs`, headers })),
    ],
    instrumentations: [
      getNodeAutoInstrumentations({
        "@opentelemetry/instrumentation-fs": { enabled: false },
        "@opentelemetry/instrumentation-dns": { enabled: false },
        "@opentelemetry/instrumentation-net": { enabled: false },
      }),
    ],
  });

  sdk.start();

  const shutdownOnExit = (signal: string) => {
    void shutdown().finally(() => {
      process.kill(process.pid, signal);
    });
  };

  process.once("SIGTERM", () => shutdownOnExit("SIGTERM"));
  process.once("SIGINT", () => shutdownOnExit("SIGINT"));
}

export async function shutdown(): Promise<void> {
  if (!sdk) return;
  try {
    await sdk.shutdown();
  } catch {
    // ignore — already shutting down
  }
  sdk = null;
}

/**
 * Build the Langfuse span processor when keys are configured, else null.
 *
 * Gated on the Langfuse credentials being present so non-Langfuse deployments
 * fall back to the generic OTLP trace exporter untouched. The `mask` hook runs
 * every exported input/output/metadata field through the same redactor the audit
 * log uses — client-side scrubbing, so personnummer / emails / secrets never
 * reach Langfuse/ClickHouse (no need for the EE server-side masking feature).
 */
function buildLangfuseProcessor(environment: string): LangfuseSpanProcessor | null {
  const publicKey = process.env.LANGFUSE_PUBLIC_KEY;
  const secretKey = process.env.LANGFUSE_SECRET_KEY;
  const baseUrl = process.env.LANGFUSE_BASEURL ?? process.env.LANGFUSE_BASE_URL;
  if (!publicKey || !secretKey || !baseUrl) return null;

  const redactEmails = process.env.AUDIT_REDACT_EMAILS !== "false";
  return new LangfuseSpanProcessor({
    publicKey,
    secretKey,
    baseUrl,
    environment,
    mask: ({ data }) => redactAuditParams(data, { redactEmails }),
    // The default filter only exports Langfuse/GenAI/known-LLM-instrumentor scopes,
    // which would silently drop our own manually-instrumented spans (the MCP
    // request/tool spans, the search span). Keep the default LLM detection AND
    // export any Ladan span that carries a `langfuse.*` attribute (e.g. the
    // session/observation attrs we set in the route + search service).
    shouldExportSpan: ({ otelSpan }) =>
      isDefaultExportSpan(otelSpan) ||
      Object.keys(otelSpan.attributes).some((k) => k.startsWith("langfuse.")),
  });
}

function parseHeaders(raw: string | undefined): Record<string, string> | undefined {
  if (!raw) return undefined;
  const out: Record<string, string> = {};
  for (const pair of raw.split(",")) {
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const key = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (key) out[key] = value;
  }
  return Object.keys(out).length ? out : undefined;
}
