/**
 * Thin re-exports for code that needs manual spans.
 *
 * `tracer` is acquired from the global tracer provider. When no SDK is
 * registered (`OTEL_ENABLED !== "true"`), this is the noop tracer and
 * every span operation is free.
 */
import { trace, type Span, SpanStatusCode } from "@opentelemetry/api";

export const tracer = trace.getTracer("eneo-knowledge");

export function recordSpanError(span: Span, err: unknown): void {
  const error = err instanceof Error ? err : new Error(String(err));
  span.recordException(error);
  span.setStatus({ code: SpanStatusCode.ERROR, message: error.message });
}

export async function withSpan<T>(
  name: string,
  attributes: Record<string, string | number | boolean> | undefined,
  fn: (span: Span) => Promise<T>,
): Promise<T> {
  return tracer.startActiveSpan(name, { attributes }, async (span) => {
    try {
      return await fn(span);
    } catch (err) {
      recordSpanError(span, err);
      throw err;
    } finally {
      span.end();
    }
  });
}
