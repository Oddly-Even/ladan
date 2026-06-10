import { describe, expect, it, vi } from "vitest";

import { ROOT_CONTEXT } from "@opentelemetry/api";
import { suppressTracing } from "@opentelemetry/core";
import type { LogRecordProcessor, SdkLogRecord } from "@opentelemetry/sdk-logs";
import type { ReadableSpan, SpanProcessor } from "@opentelemetry/sdk-trace-base";

import {
  isSelfIngestSpan,
  SelfIngestSpanFilterProcessor,
  SuppressedContextLogFilterProcessor,
} from "@/lib/otel/processors";

function spanWith(name: string, attributes: Record<string, unknown>): ReadableSpan {
  return { name, attributes } as unknown as ReadableSpan;
}

describe("isSelfIngestSpan", () => {
  it.each(["url.path", "http.target", "http.route", "next.route"])(
    "matches the ingest path in %s",
    (key) => {
      expect(isSelfIngestSpan(spanWith("POST", { [key]: "/api/otlp/v1/traces" }))).toBe(true);
    },
  );

  it("matches framework spans that only carry the path in the name", () => {
    expect(isSelfIngestSpan(spanWith("POST /api/otlp/v1/logs", {}))).toBe(true);
    expect(
      isSelfIngestSpan(spanWith("executing api route (app) /api/otlp/v1/traces/route", {})),
    ).toBe(true);
  });

  it("passes ordinary spans through", () => {
    expect(isSelfIngestSpan(spanWith("GET /collections", { "url.path": "/collections" }))).toBe(
      false,
    );
    expect(isSelfIngestSpan(spanWith("pg.query", {}))).toBe(false);
  });
});

describe("SelfIngestSpanFilterProcessor", () => {
  function innerStub() {
    return {
      onStart: vi.fn(),
      onEnd: vi.fn(),
      shutdown: vi.fn(async () => {}),
      forceFlush: vi.fn(async () => {}),
    } satisfies SpanProcessor;
  }

  it("drops ingest spans at onEnd and forwards the rest", () => {
    const inner = innerStub();
    const processor = new SelfIngestSpanFilterProcessor(inner);
    processor.onEnd(spanWith("POST /api/otlp/v1/traces", {}));
    expect(inner.onEnd).not.toHaveBeenCalled();
    const normal = spanWith("GET /collections", {});
    processor.onEnd(normal);
    expect(inner.onEnd).toHaveBeenCalledWith(normal);
  });
});

describe("SuppressedContextLogFilterProcessor", () => {
  function innerStub() {
    return {
      onEmit: vi.fn(),
      shutdown: vi.fn(async () => {}),
      forceFlush: vi.fn(async () => {}),
    } satisfies LogRecordProcessor;
  }

  it("drops records emitted under a suppressed context", () => {
    const inner = innerStub();
    const processor = new SuppressedContextLogFilterProcessor(inner);
    const record = {} as SdkLogRecord;

    processor.onEmit(record, suppressTracing(ROOT_CONTEXT));
    expect(inner.onEmit).not.toHaveBeenCalled();

    processor.onEmit(record, ROOT_CONTEXT);
    expect(inner.onEmit).toHaveBeenCalledTimes(1);

    // No context at all → nothing to suppress on; forward.
    processor.onEmit(record, undefined);
    expect(inner.onEmit).toHaveBeenCalledTimes(2);
  });
});
