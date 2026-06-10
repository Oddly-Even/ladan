import { afterEach, describe, expect, it } from "vitest";

import { logs, SeverityNumber } from "@opentelemetry/api-logs";
import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from "@opentelemetry/sdk-logs";
import pino from "pino";

import { pinoOtelStream } from "@/lib/otel/pino-otel-stream";

function providerWithMemoryExporter() {
  const exporter = new InMemoryLogRecordExporter();
  const provider = new LoggerProvider({
    processors: [new SimpleLogRecordProcessor(exporter)],
  });
  logs.setGlobalLoggerProvider(provider);
  return exporter;
}

afterEach(() => {
  logs.disable();
});

describe("pinoOtelStream", () => {
  it("emits pino lines as OTel log records with severity and attributes", () => {
    const exporter = providerWithMemoryExporter();
    const logger = pino({ level: "info" }, pinoOtelStream());

    logger.info({ jobId: 42 }, "job done");
    logger.error("boom");

    const records = exporter.getFinishedLogRecords();
    expect(records).toHaveLength(2);
    expect(records[0]!.body).toBe("job done");
    expect(records[0]!.severityNumber).toBe(SeverityNumber.INFO);
    expect(records[0]!.severityText).toBe("info");
    expect(records[0]!.attributes.jobId).toBe(42);
    // envelope fields are not duplicated into attributes
    expect(records[0]!.attributes.level).toBeUndefined();
    expect(records[0]!.attributes.msg).toBeUndefined();
    expect(records[1]!.severityNumber).toBe(SeverityNumber.ERROR);
  });

  it("maps every pino level to the matching severity", () => {
    const exporter = providerWithMemoryExporter();
    const logger = pino({ level: "trace" }, pinoOtelStream());

    logger.trace("t");
    logger.debug("d");
    logger.warn("w");
    logger.fatal("f");

    const severities = exporter.getFinishedLogRecords().map((r) => r.severityText);
    expect(severities).toEqual(["trace", "debug", "warn", "fatal"]);
  });

  it("never throws on malformed input and is inert without a provider", () => {
    logs.disable();
    const stream = pinoOtelStream();
    expect(() => stream.write("not json\n")).not.toThrow();
    expect(() => stream.write('{"level":30,"msg":"no provider"}\n')).not.toThrow();
  });
});
