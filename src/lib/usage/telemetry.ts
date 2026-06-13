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

/**
 * Build the AI SDK `experimental_telemetry` config with privacy-safe defaults.
 *
 * `recordInputs` / `recordOutputs` are forced **off**. Left at their AI-SDK
 * default (`true`) the SDK writes the raw prompt / embedded text into the
 * `ai.prompt` / `ai.value(s)` / `ai.response.*` span attributes. The Langfuse
 * span processor copies those verbatim into the observation's
 * `metadata.attributes` — which the bootstrap `mask` hook never sees (it only
 * runs on the `langfuse.observation|trace.input|output|metadata` keys), so any
 * PII in a prompt would reach ClickHouse unredacted. Where we want masked,
 * trace-visible I/O we attach it explicitly via `langfuse.observation.input` /
 * `output` (e.g. the `knowledge.retrieval` span) so it passes through the mask.
 *
 * Every `embed` / `embedMany` / `generateText` call site must route through
 * this builder rather than hand-rolling the settings object, so the masking
 * guarantee can't be silently dropped at a new call site.
 */
export function llmTelemetry(
  functionId: string,
  attribution: Omit<UsageAttribution, "phase"> | UsageAttribution,
) {
  return {
    isEnabled: true,
    functionId,
    recordInputs: false,
    recordOutputs: false,
    metadata: usageMetadata(attribution),
  } as const;
}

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
  set("ladan.eval_run_id", attribution.evalRunId);
  set("ladan.department_id", attribution.departmentId);
  set("ladan.api_key_id", attribution.apiKeyId);
  if ("phase" in attribution && attribution.phase) {
    out["ladan.call_phase"] = attribution.phase;
  }
  return out;
}
