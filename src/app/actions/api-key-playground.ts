"use server";

/**
 * Read-only actions backing a grant's copy-paste artifacts: the steering
 * prompt (the wire's `instructions` content) and the launch kit — both
 * derived from the grant's runtime tool surface. Operator-gated on
 * `manage ApiKey`; no mutation, so no audit entry.
 */
import { requireCan } from "@/lib/auth/authz";
import { resolveApiKeyCeiling } from "@/lib/auth/api-keys";
import { listCollections } from "@/lib/providers/collections";
import { describeScope } from "@/lib/mcp/tools/describe-scope";
import { buildLaunchKit, type LaunchKit } from "@/lib/mcp/launch-kit";
import { resolveOrgContext } from "@/lib/openwebui/defaults";
import {
  effectiveToolKindsForApiKey,
  effectiveToolsForApiKey,
  type EffectiveTool,
} from "@/lib/mcp/effective-tools";
import { buildAssistantSteeringPrompt } from "@/lib/mcp/steering-prompt";

/**
 * The assistant steering prompt for a grant: a copy-paste system prompt that
 * tells a host LLM to USE this grant's tools instead of answering from memory,
 * with the modular add-ons (files, ask_user, discovery, …) selected from the
 * grant's effective tool kinds. Same prompt the wire emits as the MCP
 * `instructions` field (`src/lib/mcp/server.ts`) — surfaced here for hosts (like
 * Eneo) whose API can't be configured programmatically. Operator-gated on
 * `manage ApiKey`; read-only, no audit.
 */
export async function apiKeySteeringPromptAction(apiKeyId: string): Promise<string> {
  await requireCan("manage", "ApiKey");
  // The grant's runtime-derived tool kinds — the same set the wire serves.
  const toolKinds = await effectiveToolKindsForApiKey(apiKeyId);
  // Exposure is a connect-time URL choice (`?tools=`), not a grant property, so
  // the copy-paste prompt can't know it — omit the discovery add-on here; hosts
  // that connect at `?tools=discovery` get it via the wire `instructions`.
  return buildAssistantSteeringPrompt({ toolKinds: [...toolKinds] });
}

/**
 * The grant's launch kit: the human-facing adoption artifacts (intranet
 * one-pager + announcement banner) generated from the grant's reachable
 * knowledge spaces — the same per-space records the `describe_scope` tool
 * serves the LLM, rendered in the org's language. `null` when the grant
 * reaches no collections (nothing to announce). Operator-gated on
 * `manage ApiKey`; read-only, no audit.
 */
export async function apiKeyLaunchKitAction(apiKeyId: string): Promise<LaunchKit | null> {
  await requireCan("manage", "ApiKey");

  const ceiling = await resolveApiKeyCeiling(apiKeyId);
  const collectionIds =
    ceiling.collectionIds ?? (await listCollections()).map((collection) => collection.id);
  if (collectionIds.length === 0) return null;

  const [spaces, org] = await Promise.all([describeScope(collectionIds), resolveOrgContext()]);
  if (spaces.length === 0) return null;
  return buildLaunchKit({
    spaces,
    organizationName: org.organizationName,
    language: org.language,
  });
}

/**
 * The tools a service channel actually serves, resolved against its service's
 * runtime policy — the same three inputs `/mcp/runtime/{ref}` uses. Backs the
 * service page's "Test this service" panel, so an operator can inspect and call
 * the real surface without installing an external client. Read-only, no audit.
 */
export async function serviceChannelToolsAction(apiKeyId: string): Promise<EffectiveTool[]> {
  await requireCan("manage", "ApiKey");
  return effectiveToolsForApiKey(apiKeyId);
}
