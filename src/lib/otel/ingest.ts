/**
 * OTLP/HTTP JSON ingest — the shared handler behind `/api/otlp/v1/*`.
 *
 * Ladan acting as its own OTLP backend: this deployment's web + worker
 * processes (or any other OTLP/HTTP-JSON sender the operator points here)
 * export to these routes, and spans/logs land in the `otel_span` / `otel_log`
 * tables for the /observability page.
 *
 * Auth is a static bearer (`OTEL_INGEST_KEY`) rather than an `api_key` grant:
 * both ends of the connection are deployment config (the exporter header and
 * this check are set side by side), so a DB-backed grant would only add a
 * manual minting step to every rollout. When the key is unset the routes are
 * disabled (404).
 *
 * Everything inside the handler runs under `suppressTracing(...)` so the
 * ingest of telemetry never *generates* telemetry (the recursion guard's
 * second half — see `src/lib/otel/processors.ts` for the first).
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { context } from "@opentelemetry/api";
import { suppressTracing } from "@opentelemetry/core";

import { loadConfig } from "@/lib/config";
import { logRowsFromExport, spanRowsFromExport } from "./otlp-json";
import { insertOtelLogs, insertOtelSpans } from "./store";

export type OtlpSignal = "traces" | "logs" | "metrics";

/** Bounds one export request; the SDK's batch processors stay far below it. */
const MAX_BODY_BYTES = 10 * 1024 * 1024;

function jsonResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Constant-time bearer comparison (hash both sides to equalize length). */
function keysMatch(provided: string, expected: string): boolean {
  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export async function handleOtlpIngest(request: Request, signal: OtlpSignal): Promise<Response> {
  const ingestKey = loadConfig().OTEL_INGEST_KEY;
  if (!ingestKey) {
    return jsonResponse(404, { message: "OTLP ingest is disabled (OTEL_INGEST_KEY is not set)" });
  }

  const authorization = request.headers.get("authorization") ?? "";
  const bearer = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!bearer || !keysMatch(bearer, ingestKey)) {
    return jsonResponse(401, { message: "invalid OTLP ingest bearer" });
  }

  // Only the uncompressed JSON encoding is accepted. Both are exporter
  // defaults; protobuf/gzip senders get a clear 415 instead of a parse error.
  const encoding = request.headers.get("content-encoding");
  if (encoding && encoding !== "identity") {
    return jsonResponse(415, { message: `unsupported content-encoding ${encoding}` });
  }
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    return jsonResponse(415, { message: "unsupported content-type (expected application/json)" });
  }

  const body = await request.text();
  if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
    return jsonResponse(413, { message: "export request too large" });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return jsonResponse(400, { message: "malformed OTLP JSON payload" });
  }

  // Suppress all telemetry emitted while persisting telemetry (DB driver
  // spans, pino log records, anything added later) — this is the in-handler
  // half of the recursion guard.
  return context.with(suppressTracing(context.active()), async () => {
    try {
      if (signal === "traces") {
        await insertOtelSpans(spanRowsFromExport(payload));
      } else if (signal === "logs") {
        await insertOtelLogs(logRowsFromExport(payload));
      }
      // Metrics are accepted and discarded: the SDK exports all three signals
      // to one endpoint, and a 404 here would put the metric reader into a
      // permanent retry-and-complain loop. Span aggregates cover the current
      // /observability needs; a metrics table can join the store later.
      return jsonResponse(200, {});
    } catch {
      // Retryable per the OTLP spec. Span retries are idempotent (PK upsert);
      // a mid-batch log failure can duplicate a few rows on retry, which the
      // viewer tolerates and retention bounds.
      return jsonResponse(503, { message: "telemetry store unavailable" });
    }
  });
}
