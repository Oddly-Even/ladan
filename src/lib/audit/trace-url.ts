/**
 * Build a browser deep-link to a trace in the self-hosted Langfuse UI
 * (plane 2). The audit viewer renders this as an "open full trace" link on
 * rows that carry a `trace_id`.
 *
 * Returns `null` when the linkage can't be built — no `trace_id` on the row,
 * or Langfuse isn't configured for this deployment (`LANGFUSE_HOST` /
 * `LANGFUSE_PROJECT_ID` unset). Callers treat `null` as "no link".
 *
 * `LANGFUSE_HOST` is the *browser-facing* base (e.g. http://localhost:3100),
 * distinct from the server-side `LANGFUSE_BASEURL` (service DNS) used by the
 * exporter — a link the operator clicks must resolve from their machine.
 */
import { loadConfig } from "@/lib/config";

export function langfuseTraceUrl(traceId: string | null | undefined): string | null {
  if (!traceId) return null;
  const { LANGFUSE_HOST, LANGFUSE_PROJECT_ID } = loadConfig();
  if (!LANGFUSE_HOST || !LANGFUSE_PROJECT_ID) return null;
  const base = LANGFUSE_HOST.replace(/\/+$/, "");
  return `${base}/project/${LANGFUSE_PROJECT_ID}/traces/${traceId}`;
}
