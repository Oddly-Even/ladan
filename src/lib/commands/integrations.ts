/**
 * Cross-integration resolver shared by the goal-funnel "Reach" step and the
 * collection MCP-exposure panel. Answers one question — "which downstream chat
 * integrations does this deployment have configured?" — so the UI shows ONLY the
 * integration(s) the org actually uses (an Eneo org never sees OpenWebUI, and
 * vice versa).
 *
 * OpenWebUI and Eneo are deliberately bespoke parallel modules, so this only
 * composes their existing list commands; the per-integration expose logic lives
 * in `commands/openwebui.ts` + `commands/eneo.ts`.
 */
import type { AuthzContext } from "@/lib/auth/authz-context";
import { loadCollectionBySlug } from "@/lib/providers/collections";
import { listConnections as listOpenWebUiConnections } from "@/lib/openwebui/connection";
import { listConnections as listEneoConnections } from "@/lib/eneo/connection";

export type ReachTarget = { id: string; label: string };
export type ReachTargets = { openwebui: ReachTarget[]; eneo: ReachTarget[] };

/**
 * The configured connections per integration. Gated on the `McpServer` admin
 * surface (the same surface that owns both integrations); a caller without it
 * gets empty lists (the Reach UI then shows an "ask an admin" hint) rather than
 * an authz throw — this resolver is a read used to decide what to render, not a
 * mutation. Calls the connection layer directly (already gated here) to avoid an
 * import cycle with the two expose commands.
 */
export async function resolveReachTargets(authz: AuthzContext): Promise<ReachTargets> {
  if (!authz.ability.can("manage", "McpServer")) return { openwebui: [], eneo: [] };
  const [owui, eneo] = await Promise.all([listOpenWebUiConnections(), listEneoConnections()]);
  return {
    openwebui: owui.map((c) => ({ id: c.id, label: c.label })),
    eneo: eneo.map((c) => ({ id: c.id, label: c.label })),
  };
}

/**
 * The id of a collection's auto-paired knowledge endpoint — the unit both expose
 * commands hand to their integration's pairing. Throws if the collection (or, for
 * a legacy row, its endpoint) is missing.
 */
export async function resolveCollectionPairedEndpointId(collectionSlug: string): Promise<string> {
  const collection = await loadCollectionBySlug(collectionSlug);
  if (!collection) throw new Error(`collection ${collectionSlug} not found`);
  if (!collection.pairedMcpServerId) {
    throw new Error(`collection ${collectionSlug} has no paired knowledge endpoint`);
  }
  return collection.pairedMcpServerId;
}
