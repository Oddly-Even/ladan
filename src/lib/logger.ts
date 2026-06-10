import pino from "pino";
import pretty from "pino-pretty";

import { pinoOtelStream } from "./otel/pino-otel-stream";

const isDev = process.env.NODE_ENV !== "production";
const level = process.env.LOG_LEVEL ?? (isDev ? "debug" : "info");

// Defense in depth: current call sites never log secret values, but logs flow
// to the OTLP backend via the Pino instrumentation, so one careless
// `log.info({ row })` of a credential-bearing object would ship it. Redact the
// obvious key names at any nesting depth before serialization.
const SECRET_KEYS = [
  "password",
  "token",
  "bearer",
  "cleartext",
  "apiKey",
  "api_key",
  "secret",
  "authorization",
  "cookie",
];
const redact = {
  paths: SECRET_KEYS.flatMap((k) => [k, `*.${k}`, `*.*.${k}`]),
  censor: "<redacted>",
};

// In dev, pretty-print on the main thread (pass pino-pretty as a sync
// destination stream) rather than via pino's `transport` option. The transport
// option spawns a thread-stream worker that pipes to stdout, and under
// `bun --watch` each hot reload creates a new transport without tearing down the
// old one's stdout listeners — they accumulate until Node's MaxListenersExceeded
// warning fires. The main-thread stream has no such worker, so no listener churn.
//
// The OTel bridge rides along as a second multistream destination — see
// src/lib/otel/pino-otel-stream.ts for why log export is wired here instead of
// relying on @opentelemetry/instrumentation-pino's loader hook. Inert (noop
// logger, no overhead beyond the JSON parse) when OTEL_ENABLED is not "true".
const consoleStream = isDev
  ? pretty({ colorize: true, translateTime: "HH:MM:ss.l", singleLine: false })
  : process.stdout;

export const logger =
  process.env.OTEL_ENABLED === "true"
    ? pino(
        { level, redact },
        pino.multistream([
          { level, stream: consoleStream },
          { level, stream: pinoOtelStream() },
        ]),
      )
    : pino({ level, redact }, consoleStream);
