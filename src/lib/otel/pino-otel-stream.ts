/**
 * Pino → OTel logs bridge that does NOT depend on module patching.
 *
 * `@opentelemetry/instrumentation-pino` hooks pino through the CJS loader
 * (require-in-the-middle). That hook never fires for ESM specifier imports
 * under Bun — which is how every worker (and, via `bun run start`, the prod
 * web server) loads pino — so its log records silently never reached the OTLP
 * exporter (the prod `otel_log` table sat at zero rows). This stream is wired
 * directly into the logger as a second destination instead: every pino line is
 * re-emitted through the OTel Logs API, which works identically under Node and
 * Bun. The pino instrumentation's own log sending is disabled in bootstrap.ts
 * so nothing is exported twice.
 *
 * Behavior notes:
 *   - The OTel logger is resolved per write from the global provider, so the
 *     bridge is inert (noop logger) until `register()` has run and works no
 *     matter which module got imported first.
 *   - pino calls `write` synchronously in the emitting tick, so
 *     `context.active()` still carries the surrounding span — the SDK stamps
 *     trace_id/span_id onto the record, and the suppressed-context recursion
 *     guard (processors.ts) sees the ingest handler's suppression flag.
 *   - Redaction already happened: pino serializes (and censors) before the
 *     stream sees the line.
 */
import { logs, SeverityNumber, type AnyValueMap } from "@opentelemetry/api-logs";

/** pino numeric levels → OTLP severity. */
const PINO_LEVEL_SEVERITY: Array<[number, SeverityNumber, string]> = [
  [60, SeverityNumber.FATAL, "fatal"],
  [50, SeverityNumber.ERROR, "error"],
  [40, SeverityNumber.WARN, "warn"],
  [30, SeverityNumber.INFO, "info"],
  [20, SeverityNumber.DEBUG, "debug"],
  [10, SeverityNumber.TRACE, "trace"],
];

function severityOf(level: number): { severityNumber: SeverityNumber; severityText: string } {
  for (const [pinoLevel, severityNumber, severityText] of PINO_LEVEL_SEVERITY) {
    if (level >= pinoLevel) return { severityNumber, severityText };
  }
  return { severityNumber: SeverityNumber.TRACE, severityText: "trace" };
}

/** pino line fields that are envelope, not payload. */
const ENVELOPE_KEYS = new Set(["level", "time", "msg", "pid", "hostname"]);

export type PinoOtelStream = { write: (line: string) => void };

export function pinoOtelStream(): PinoOtelStream {
  return {
    write(line: string): void {
      // A logging path must never throw into the application.
      try {
        const record = JSON.parse(line) as Record<string, unknown>;
        const level = typeof record.level === "number" ? record.level : 30;
        // JSON.parse output is AnyValue-shaped by construction.
        const attributes: AnyValueMap = {};
        for (const [key, value] of Object.entries(record)) {
          if (!ENVELOPE_KEYS.has(key)) attributes[key] = value as AnyValueMap[string];
        }
        logs.getLogger("ladan-pino").emit({
          ...severityOf(level),
          body: typeof record.msg === "string" ? record.msg : "",
          timestamp: typeof record.time === "number" ? record.time : Date.now(),
          attributes,
        });
      } catch {
        // malformed line (or no provider yet) — drop, stdout still has it
      }
    },
  };
}
