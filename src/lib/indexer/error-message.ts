/**
 * Human-readable error messages for the crawl/index pipeline.
 *
 * The bare `Error.message` is often useless for the operator. The biggest
 * offender is the AI SDK's `APICallError`, whose message is a flat
 * `"Invalid JSON response"` even though the error object carries the HTTP
 * status and the raw provider body that explain WHAT actually went wrong
 * (a 413 payload-too-large, a 429 rate-limit HTML page, a 502 from a proxy).
 * `describeIndexingError` unpacks those fields into one line so the Source
 * detail "Errors" dialog tells the operator something actionable.
 */
import { APICallError } from "@ai-sdk/provider";

/** Max chars of a provider response body to inline into the message. */
const RESPONSE_BODY_SNIPPET_CHARS = 500;

/** Collapse whitespace so an HTML/multi-line error body reads as one line. */
function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Turn an unknown thrown value into a single, operator-facing error string.
 * Special-cases `APICallError` to surface the HTTP status + a snippet of the
 * provider's response body; falls back to `Error.message` / `String(err)`.
 */
export function describeIndexingError(err: unknown): string {
  if (APICallError.isInstance(err)) {
    const parts: string[] = [err.message];
    if (typeof err.statusCode === "number") parts[0] = `${err.message} (HTTP ${err.statusCode})`;
    const body = err.responseBody ? collapse(err.responseBody) : "";
    if (body) {
      const snippet =
        body.length > RESPONSE_BODY_SNIPPET_CHARS
          ? `${body.slice(0, RESPONSE_BODY_SNIPPET_CHARS)}…`
          : body;
      parts.push(snippet);
    }
    return parts.join(": ");
  }
  if (err instanceof Error) return err.message;
  return String(err);
}
