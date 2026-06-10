/**
 * End-to-end coverage for the built-in telemetry store: the OTLP ingest
 * routes (auth, encoding gates, idempotent span writes), the /observability
 * read queries, and the retention purge.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { _resetConfigCache } from "@/lib/config";
import { db } from "@/lib/db/client";
import {
  getOtelTraceLogs,
  getOtelTraceSpans,
  listOtelLogs,
  listOtelTraces,
  purgeExpiredOtel,
} from "@/lib/otel/store";
import { POST as postTraces } from "@/app/api/otlp/v1/traces/route";
import { POST as postLogs } from "@/app/api/otlp/v1/logs/route";
import { POST as postMetrics } from "@/app/api/otlp/v1/metrics/route";

const INGEST_KEY = "test-otel-ingest-key-0123456789";
const TRACE_ID = "0af7651916cd43dd8448eb211c80319c";
const ROOT_SPAN = "b7ad6b7169203331";
const CHILD_SPAN = "00f067aa0ba902b7";

const NOW_NANOS = BigInt(Date.now()) * 1_000_000n;
const nano = (offsetMs: number) => (NOW_NANOS + BigInt(offsetMs) * 1_000_000n).toString();

let priorKey: string | undefined;

beforeAll(() => {
  priorKey = process.env.OTEL_INGEST_KEY;
  process.env.OTEL_INGEST_KEY = INGEST_KEY;
  _resetConfigCache();
});

afterAll(() => {
  if (priorKey === undefined) delete process.env.OTEL_INGEST_KEY;
  else process.env.OTEL_INGEST_KEY = priorKey;
  _resetConfigCache();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE otel_span, otel_log`);
});

function request(
  path: string,
  body: unknown,
  opts: { bearer?: string | null; headers?: Record<string, string> } = {},
): Request {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...(opts.bearer === null ? {} : { authorization: `Bearer ${opts.bearer ?? INGEST_KEY}` }),
    ...opts.headers,
  };
  return new Request(`http://localhost:3001${path}`, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function tracePayload(spans: Record<string, unknown>[], service = "ladan") {
  return {
    resourceSpans: [
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: service } }] },
        scopeSpans: [{ scope: { name: "test" }, spans }],
      },
    ],
  };
}

function span(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    traceId: TRACE_ID,
    spanId: ROOT_SPAN,
    name: "GET /collections",
    kind: 2,
    startTimeUnixNano: nano(0),
    endTimeUnixNano: nano(120),
    status: { code: 0 },
    ...overrides,
  };
}

function logPayload(records: Record<string, unknown>[], service = "ladan") {
  return {
    resourceLogs: [
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: service } }] },
        scopeLogs: [{ scope: { name: "pino" }, logRecords: records }],
      },
    ],
  };
}

describe("OTLP ingest auth and encoding gates", () => {
  it("404s when the ingest key is not configured", async () => {
    delete process.env.OTEL_INGEST_KEY;
    _resetConfigCache();
    try {
      const res = await postTraces(request("/api/otlp/v1/traces", tracePayload([span()])));
      expect(res.status).toBe(404);
    } finally {
      process.env.OTEL_INGEST_KEY = INGEST_KEY;
      _resetConfigCache();
    }
  });

  it("401s a missing or wrong bearer", async () => {
    expect(
      (await postTraces(request("/api/otlp/v1/traces", tracePayload([span()]), { bearer: null })))
        .status,
    ).toBe(401);
    expect(
      (
        await postTraces(
          request("/api/otlp/v1/traces", tracePayload([span()]), { bearer: "wrong-key-wrong-key" }),
        )
      ).status,
    ).toBe(401);
  });

  it("415s compressed or non-JSON requests", async () => {
    expect(
      (
        await postTraces(
          request("/api/otlp/v1/traces", tracePayload([span()]), {
            headers: { "content-encoding": "gzip" },
          }),
        )
      ).status,
    ).toBe(415);
    expect(
      (
        await postTraces(
          request("/api/otlp/v1/traces", tracePayload([span()]), {
            headers: { "content-type": "application/x-protobuf" },
          }),
        )
      ).status,
    ).toBe(415);
  });

  it("400s malformed JSON", async () => {
    expect((await postTraces(request("/api/otlp/v1/traces", "{nope"))).status).toBe(400);
  });

  it("accepts and discards metrics", async () => {
    const res = await postMetrics(request("/api/otlp/v1/metrics", { resourceMetrics: [] }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({});
  });
});

describe("trace ingest + reads", () => {
  it("stores spans idempotently and serves the trace list + detail", async () => {
    const payload = tracePayload([
      span(),
      span({
        spanId: CHILD_SPAN,
        parentSpanId: ROOT_SPAN,
        name: "pg.query",
        kind: 3,
        startTimeUnixNano: nano(10),
        endTimeUnixNano: nano(60),
        status: { code: 2, message: "relation missing" },
      }),
    ]);
    expect((await postTraces(request("/api/otlp/v1/traces", payload))).status).toBe(200);
    // Exporter retry re-delivers the same batch — the PK dedupes it.
    expect((await postTraces(request("/api/otlp/v1/traces", payload))).status).toBe(200);

    const { rows, total } = await listOtelTraces({}, { page: 1, pageSize: 10 });
    expect(total).toBe(1);
    expect(rows[0]).toMatchObject({
      traceId: TRACE_ID,
      name: "GET /collections",
      service: "ladan",
      spanCount: 2,
      errorCount: 1,
    });
    expect(rows[0]!.durationMs).toBeCloseTo(120);

    // The whole-trace error filter catches the child failure.
    const errored = await listOtelTraces({ status: "error" }, { page: 1, pageSize: 10 });
    expect(errored.total).toBe(1);
    const ok = await listOtelTraces({ status: "ok" }, { page: 1, pageSize: 10 });
    expect(ok.total).toBe(0);

    const spans = await getOtelTraceSpans(TRACE_ID);
    expect(spans.map((s) => [s.name, s.depth])).toEqual([
      ["GET /collections", 0],
      ["pg.query", 1],
    ]);
    expect(spans[1]).toMatchObject({ statusCode: "error", statusMessage: "relation missing" });
  });
});

describe("log ingest + reads", () => {
  it("stores logs and filters by severity, service, and text", async () => {
    const payload = logPayload([
      {
        timeUnixNano: nano(0),
        severityNumber: 9,
        severityText: "info",
        body: { stringValue: "crawl started" },
        traceId: TRACE_ID,
        spanId: ROOT_SPAN,
      },
      {
        timeUnixNano: nano(5),
        severityNumber: 17,
        severityText: "error",
        body: { stringValue: "crawl failed: timeout" },
        traceId: TRACE_ID,
      },
    ]);
    expect((await postLogs(request("/api/otlp/v1/logs", payload))).status).toBe(200);

    const all = await listOtelLogs({}, { page: 1, pageSize: 10 });
    expect(all.total).toBe(2);
    // Newest first.
    expect(all.rows[0]!.body).toBe("crawl failed: timeout");

    const errors = await listOtelLogs({ severity: "error" }, { page: 1, pageSize: 10 });
    expect(errors.total).toBe(1);
    expect(errors.rows[0]!.severityNumber).toBe(17);

    expect((await listOtelLogs({ q: "timeout" }, { page: 1, pageSize: 10 })).total).toBe(1);
    expect((await listOtelLogs({ service: "nope" }, { page: 1, pageSize: 10 })).total).toBe(0);

    const traceLogs = await getOtelTraceLogs(TRACE_ID);
    expect(traceLogs).toHaveLength(2);
    expect(traceLogs[0]!.body).toBe("crawl started");
  });
});

describe("retention purge", () => {
  it("deletes only rows older than the window", async () => {
    const oldNano = (BigInt(Date.now() - 40 * 24 * 60 * 60 * 1000) * 1_000_000n).toString();
    await postTraces(
      request(
        "/api/otlp/v1/traces",
        tracePayload([
          span(),
          span({
            traceId: "1af7651916cd43dd8448eb211c80319c",
            name: "ancient",
            startTimeUnixNano: oldNano,
            endTimeUnixNano: oldNano,
          }),
        ]),
      ),
    );
    await postLogs(
      request(
        "/api/otlp/v1/logs",
        logPayload([
          { timeUnixNano: nano(0), severityNumber: 9, body: { stringValue: "fresh" } },
          { timeUnixNano: oldNano, severityNumber: 9, body: { stringValue: "ancient" } },
        ]),
      ),
    );

    const purged = await purgeExpiredOtel(30);
    expect(purged).toEqual({ spans: 1, logs: 1 });

    expect((await listOtelTraces({}, { page: 1, pageSize: 10 })).total).toBe(1);
    const logs = await listOtelLogs({}, { page: 1, pageSize: 10 });
    expect(logs.total).toBe(1);
    expect(logs.rows[0]!.body).toBe("fresh");
  });
});
