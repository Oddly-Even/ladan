/**
 * Side-effect OTel registration — `import "@/lib/otel/register"` as the FIRST
 * import of a process entrypoint (the workers).
 *
 * Registration must happen during import *evaluation*. ESM hoists static
 * imports: an entrypoint that imports `register` and calls it in its module
 * body runs the call only after every sibling import (pino, ioredis, bullmq)
 * has already been evaluated — too late for the instrumentation hooks to patch
 * those modules. That ordering bug shipped once: worker pino lines never
 * reached the OTLP logs exporter because pino was loaded before the hook
 * existed. Importing this module first evaluates `register()` before any
 * instrumented module loads.
 *
 * Next.js does not use this module: `instrumentation.ts` awaits dynamic
 * imports sequentially, which gives the same ordering guarantee explicitly.
 */
import { register } from "./bootstrap";

register();
