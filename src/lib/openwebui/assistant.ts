/**
 * Turnkey "Knowledge Assistant" provisioning, shared by the MCP op (`ops.ts`)
 * and the pairing flow (`pairing.ts`). Bundles, onto a single OpenWebUI model
 * preset: a tool-savvy system prompt, starter chips, and the tool bindings
 * (`meta.toolIds`) that wire in Ladan's file bridge + tool servers.
 *
 * Tool binding is the fiddly part. OpenWebUI binds:
 *   - a native tool by its stable id — here `ladan_file_bridge` (reliable), and
 *   - a global tool *server* by `server:<n>`, where `<n>` is the server's
 *     POSITIONAL index in `TOOL_SERVER_CONNECTIONS` (fragile — it shifts if the
 *     list is reordered, so we recompute it from the live list every time and
 *     treat it as best-effort; the bridge is the binding you can rely on).
 * `meta.toolIds` is read-union-written: `deepMerge` replaces arrays, so we fold
 * in any ids already on the preset rather than clobbering them.
 */
import { loadConfig } from "@/lib/config";
import type { OpenWebUiClient, OpenWebUiModel } from "./client";
import { LADAN_FILE_BRIDGE_TOOL_ID } from "./bridge-source.generated";
import { LADAN_MODEL_TAG } from "./defaults";

export type ProvisionAssistantInput = {
  modelId: string;
  baseModelId: string;
  name: string;
  systemPrompt: string;
  suggestionPrompts: string[];
};

/** Read the current `meta.toolIds` off a preset as a string[] (empty if absent). */
function readToolIds(model: OpenWebUiModel | null): string[] {
  const ids = (model?.meta as { toolIds?: unknown } | undefined)?.toolIds;
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
}

/**
 * Create or update the assistant preset. Existence is checked by id against the
 * model list; tool bindings union the bridge + any Ladan tool servers (matched
 * by `PUBLIC_BASE_URL` prefix) onto whatever the preset already had. Returns the
 * model id.
 */
export async function provisionAssistant(
  client: OpenWebUiClient,
  input: ProvisionAssistantInput,
): Promise<string> {
  const models = await client.listModels();
  const existing = models.find((m) => m.id === input.modelId) ?? null;

  const base = loadConfig().PUBLIC_BASE_URL;
  const toolServers = await client.getToolServers();
  const ladanServerBindings = toolServers.flatMap((e, i) =>
    typeof e.url === "string" && e.url.startsWith(base) ? [`server:${i}`] : [],
  );
  const toolIds = [
    ...new Set([...readToolIds(existing), LADAN_FILE_BRIDGE_TOOL_ID, ...ladanServerBindings]),
  ];

  const params = { system: input.systemPrompt };
  const meta = {
    suggestion_prompts: input.suggestionPrompts.map((content) => ({ content })),
    toolIds,
    // Tag so the preset is filterable/identifiable in OpenWebUI's model selector
    // (OpenWebUI has no model folders — tags are the grouping primitive).
    tags: [{ name: LADAN_MODEL_TAG }],
  };

  if (existing) {
    await client.updateModel(input.modelId, {
      base_model_id: input.baseModelId,
      name: input.name,
      params,
      meta,
    });
  } else {
    await client.createModel({
      id: input.modelId,
      name: input.name,
      base_model_id: input.baseModelId,
      params,
      meta,
    });
  }
  return input.modelId;
}
