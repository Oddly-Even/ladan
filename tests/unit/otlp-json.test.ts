import { describe, expect, it } from "vitest";

import { decodeAttributes, logRowsFromExport, spanRowsFromExport } from "@/lib/otel/otlp-json";

/** 2024-01-15T10:00:00Z in unix nanos, as the spec's decimal string. */
const T0 = "1705312800000000000";
/** T0 + 250ms. */
const T1 = "1705312800250000000";

function tracePayload(span: Record<string, unknown>) {
  return {
    resourceSpans: [
      {
        resource: {
          attributes: [
            { key: "service.name", value: { stringValue: "ladan" } },
            { key: "deployment.environment.name", value: { stringValue: "test" } },
          ],
        },
        scopeSpans: [{ scope: { name: "next.js" }, spans: [span] }],
      },
    ],
  };
}

describe("decodeAttributes", () => {
  it("decodes every AnyValue variant", () => {
    expect(
      decodeAttributes([
        { key: "s", value: { stringValue: "x" } },
        { key: "b", value: { boolValue: true } },
        { key: "i", value: { intValue: "42" } },
        { key: "in", value: { intValue: 7 } },
        { key: "d", value: { doubleValue: 1.5 } },
        {
          key: "a",
          value: { arrayValue: { values: [{ intValue: "1" }, { stringValue: "two" }] } },
        },
        {
          key: "kv",
          value: { kvlistValue: { values: [{ key: "inner", value: { stringValue: "v" } }] } },
        },
      ]),
    ).toEqual({
      s: "x",
      b: true,
      i: 42,
      in: 7,
      d: 1.5,
      a: [1, "two"],
      kv: { inner: "v" },
    });
  });

  it("tolerates malformed entries", () => {
    expect(decodeAttributes([null, "x", { value: { stringValue: "no key" } }])).toEqual({});
    expect(decodeAttributes(undefined)).toEqual({});
  });
});

describe("spanRowsFromExport", () => {
  it("maps a full span", () => {
    const rows = spanRowsFromExport(
      tracePayload({
        traceId: "0AF7651916CD43DD8448EB211C80319C",
        spanId: "B7AD6B7169203331",
        parentSpanId: "00F067AA0BA902B7",
        name: "GET /collections",
        kind: 2,
        startTimeUnixNano: T0,
        endTimeUnixNano: T1,
        attributes: [{ key: "http.route", value: { stringValue: "/collections" } }],
        status: { code: 2, message: "boom" },
        events: [
          {
            timeUnixNano: T1,
            name: "exception",
            attributes: [{ key: "exception.message", value: { stringValue: "boom" } }],
          },
        ],
      }),
    );

    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.traceId).toBe("0af7651916cd43dd8448eb211c80319c");
    expect(row.spanId).toBe("b7ad6b7169203331");
    expect(row.parentSpanId).toBe("00f067aa0ba902b7");
    expect(row.name).toBe("GET /collections");
    expect(row.kind).toBe("server");
    expect(row.service).toBe("ladan");
    expect(row.scope).toBe("next.js");
    expect(row.startedAt.toISOString()).toBe("2024-01-15T10:00:00.000Z");
    expect(row.durationMs).toBeCloseTo(250);
    expect(row.statusCode).toBe("error");
    expect(row.statusMessage).toBe("boom");
    expect(row.attributes).toEqual({ "http.route": "/collections" });
    // service.name is the `service` column, not a duplicated attribute.
    expect(row.resourceAttributes).toEqual({ "deployment.environment.name": "test" });
    expect(row.events).toEqual([
      {
        time: "2024-01-15T10:00:00.250Z",
        name: "exception",
        attributes: { "exception.message": "boom" },
      },
    ]);
  });

  it("accepts proto3 enum names and numeric timestamps", () => {
    const rows = spanRowsFromExport(
      tracePayload({
        traceId: "0af7651916cd43dd8448eb211c80319c",
        spanId: "b7ad6b7169203331",
        name: "client call",
        kind: "SPAN_KIND_CLIENT",
        startTimeUnixNano: 1705312800000000000,
        endTimeUnixNano: 1705312800250000000,
        status: { code: "STATUS_CODE_OK" },
      }),
    );
    expect(rows[0]!.kind).toBe("client");
    expect(rows[0]!.statusCode).toBe("ok");
    expect(rows[0]!.parentSpanId).toBeNull();
    expect(rows[0]!.events).toEqual([]);
  });

  it("skips spans without ids or timestamps and unknown service names fall back", () => {
    const payload = {
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                { spanId: "b7ad6b7169203331", startTimeUnixNano: T0, endTimeUnixNano: T1 },
                { traceId: "0af7651916cd43dd8448eb211c80319c", spanId: "b7ad6b7169203331" },
                {
                  traceId: "0af7651916cd43dd8448eb211c80319c",
                  spanId: "b7ad6b7169203331",
                  name: "ok",
                  startTimeUnixNano: T0,
                  endTimeUnixNano: T1,
                },
              ],
            },
          ],
        },
      ],
    };
    const rows = spanRowsFromExport(payload);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.service).toBe("unknown");
  });

  it("returns no rows for junk payloads", () => {
    expect(spanRowsFromExport(null)).toEqual([]);
    expect(spanRowsFromExport("nope")).toEqual([]);
    expect(spanRowsFromExport({ resourceSpans: "nope" })).toEqual([]);
  });

  it("resolves bare HTTP-method span names from path attributes", () => {
    const base = {
      traceId: "0af7651916cd43dd8448eb211c80319c",
      spanId: "b7ad6b7169203331",
      startTimeUnixNano: T0,
      endTimeUnixNano: T1,
    };
    const nameOf = (span: Record<string, unknown>) =>
      spanRowsFromExport(tracePayload(span))[0]!.name;

    expect(
      nameOf({
        ...base,
        name: "GET",
        attributes: [{ key: "http.route", value: { stringValue: "/api/collections/[slug]" } }],
      }),
    ).toBe("GET /api/collections/[slug]");
    // legacy http.target keeps the path, drops the query
    expect(
      nameOf({
        ...base,
        name: "POST",
        attributes: [{ key: "http.target", value: { stringValue: "/api/uploads?x=1" } }],
      }),
    ).toBe("POST /api/uploads");
    // no path attribute → name stays bare
    expect(nameOf({ ...base, name: "GET" })).toBe("GET");
    // already-routed names are untouched
    expect(
      nameOf({
        ...base,
        name: "GET /collections",
        attributes: [{ key: "http.route", value: { stringValue: "/other" } }],
      }),
    ).toBe("GET /collections");
  });
});

describe("logRowsFromExport", () => {
  function logPayload(record: Record<string, unknown>) {
    return {
      resourceLogs: [
        {
          resource: { attributes: [{ key: "service.name", value: { stringValue: "ladan" } }] },
          scopeLogs: [{ scope: { name: "pino" }, logRecords: [record] }],
        },
      ],
    };
  }

  it("maps a full log record", () => {
    const rows = logRowsFromExport(
      logPayload({
        timeUnixNano: T0,
        severityNumber: 17,
        severityText: "error",
        body: { stringValue: "crawl failed" },
        traceId: "0AF7651916CD43DD8448EB211C80319C",
        spanId: "B7AD6B7169203331",
        attributes: [{ key: "jobId", value: { stringValue: "42" } }],
      }),
    );
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.ts.toISOString()).toBe("2024-01-15T10:00:00.000Z");
    expect(row.severityNumber).toBe(17);
    expect(row.severityText).toBe("error");
    expect(row.body).toBe("crawl failed");
    expect(row.traceId).toBe("0af7651916cd43dd8448eb211c80319c");
    expect(row.spanId).toBe("b7ad6b7169203331");
    expect(row.service).toBe("ladan");
    expect(row.scope).toBe("pino");
    expect(row.attributes).toEqual({ jobId: "42" });
  });

  it("falls back to observedTimeUnixNano and stringifies structured bodies", () => {
    const rows = logRowsFromExport(
      logPayload({
        timeUnixNano: "0",
        observedTimeUnixNano: T1,
        severityNumber: "SEVERITY_NUMBER_WARN",
        body: { kvlistValue: { values: [{ key: "msg", value: { stringValue: "x" } }] } },
      }),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.ts.toISOString()).toBe("2024-01-15T10:00:00.250Z");
    expect(rows[0]!.severityNumber).toBe(13);
    expect(rows[0]!.body).toBe('{"msg":"x"}');
    expect(rows[0]!.traceId).toBeNull();
  });

  it("skips records without any timestamp", () => {
    expect(
      logRowsFromExport(logPayload({ severityNumber: 9, body: { stringValue: "x" } })),
    ).toEqual([]);
  });
});
