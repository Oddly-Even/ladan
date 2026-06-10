import pino from "pino";
import pretty from "pino-pretty";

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
export const logger = isDev
  ? pino(
      { level, redact },
      pretty({ colorize: true, translateTime: "HH:MM:ss.l", singleLine: false }),
    )
  : pino({ level, redact });
