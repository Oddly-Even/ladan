/**
 * Shape conversion: `UsageAttribution` → AI SDK `experimental_telemetry.metadata`.
 *
 * AI SDK v6 accepts `Record<string, AttributeValue>` (OTel's
 * `AttributeValue` = `string | number | boolean | array`, NEVER `null` /
 * `undefined`). We drop nullish fields so the SDK doesn't reject the
 * settings object.
 *
 * Used at every `generateText` / `embed` / `embedMany` call site —
 * forward-compat with Phase 2's OTel SDK: the metadata flows into the
 * `ai.*` span as attributes; in Phase 1 with no SDK registered it lands
 * on the noop tracer and is free.
 */
import type { UsageAttribution } from "./types";

type AttributeValue = string | number | boolean;

export function usageMetadata(
  attribution: Omit<UsageAttribution, "phase"> | UsageAttribution,
): Record<string, AttributeValue> {
  const out: Record<string, AttributeValue> = {};
  const set = (key: string, value: string | null | undefined): void => {
    if (value != null && value !== "") out[key] = value;
  };
  set("ladan.mcp_server_id", attribution.mcpServerId);
  set("ladan.mcp_session_id", attribution.mcpSessionId);
  set("ladan.tool_name", attribution.toolName);
  set("ladan.collection_id", attribution.collectionId);
  set("ladan.uploaded_file_id", attribution.uploadedFileId);
  set("ladan.crawl_run_id", attribution.crawlRunId);
  set("ladan.department_id", attribution.departmentId);
  if ("phase" in attribution && attribution.phase) {
    out["ladan.call_phase"] = attribution.phase;
  }
  return out;
}
