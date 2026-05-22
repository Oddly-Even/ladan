/**
 * Wrap an LLM call site in a dedicated OTel span.
 *
 * The Vercel AI SDK's `experimental_telemetry` creates `ai.embed` /
 * `ai.generateText` spans that end *before* `await` returns. By the time
 * the caller invokes `recordLlmUsage`, those spans are gone and
 * `trace.getActiveSpan()` resolves to the next span up — typically the
 * HTTP route — causing per-call `ladan.*` / `gen_ai.*` attributes to land
 * on the wrong span and to overwrite each other across calls within one
 * request.
 *
 * `withLlmSpan` opens a dedicated `llm.embed` / `llm.complete` span that
 * stays alive across both the AI SDK call *and* the subsequent
 * `recordLlmUsage` invocation. The AI SDK spans become children; the
 * recorder's `setAttribute` calls land on the right span.
 *
 * No-op overhead when no SDK is registered (`OTEL_ENABLED !== "true"`):
 * the global tracer is the noop tracer, `startActiveSpan` runs the
 * callback synchronously with a noop span.
 */
import type { CallPhase } from "./types";
import { recordSpanError, tracer } from "@/lib/otel";

export async function withLlmSpan<T>(phase: CallPhase, fn: () => Promise<T>): Promise<T> {
  const spanName = phase.endsWith("-embed") ? "llm.embed" : "llm.complete";
  return tracer.startActiveSpan(
    spanName,
    { attributes: { "ladan.call_phase": phase } },
    async (span) => {
      try {
        return await fn();
      } catch (err) {
        recordSpanError(span, err);
        throw err;
      } finally {
        span.end();
      }
    },
  );
}
