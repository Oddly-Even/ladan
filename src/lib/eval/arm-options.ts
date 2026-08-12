/**
 * Options for the eval arm builder. The launch dialog lets an operator pick an
 * arm *source* — a grant (api_key) — and then a tool from the grant's derived
 * RUNTIME surface (the same row-less build `/mcp/runtime/{channelRef}`
 * serves). Tools are gated the same way `runtimeToolDefs` gates them: search
 * over a non-empty ceiling, synthesis only with a deployment-default
 * completion model, capability-filtered per grant. Connection-callback grants
 * (the OpenWebUI pairing bearer) are infrastructure, not integrations —
 * excluded.
 */
import { isNotNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, openwebuiConnection } from "@/lib/db/schema";
import { resolveDeploymentRuntimeModels } from "@/lib/runtime/policy";
import { listApiKeys } from "@/lib/auth/api-keys";
import { toolKindAllowedByCapabilities } from "@/lib/mcp/tools/capabilities";
import { mapServicesByGrantIds } from "@/lib/services/relations";
import type { EvalToolKind } from "./types";

export type EvalGrantOption = {
  id: string;
  name: string;
  /** The grant's collection ceiling. `null` ⇒ unrestricted; `[]` ⇒ nothing. */
  collectionIds: string[] | null;
  /** Owning service when the grant is a service channel — arm targets are
   *  labelled by the service, not the raw grant. */
  service: { id: string; slug: string; name: string } | null;
  /** Eval tools on the grant's derived runtime surface (incl. assistant_chat). */
  runtimeTools: EvalToolKind[];
};

/** A grant offered in the set-creation "test a grant" picker (eval-capable only). */
export type EvalSetGrantOption = {
  id: string;
  name: string;
  /** The grant's collection ceiling. `null` ⇒ unrestricted; `[]` ⇒ nothing. */
  collectionIds: string[] | null;
  /** Owning service when the grant is a service channel — the default choice. */
  service: { id: string; slug: string; name: string } | null;
};

export type EvalArmOptions = {
  grants: EvalGrantOption[];
};

/**
 * Grants that exist as connection plumbing rather than as integrations — the
 * OpenWebUI pairing's callback bearer. It has no collection ceiling (it must
 * serve every provisioned model), so offering it would flood the picker, and
 * evaluating it answers no operator question.
 */
async function connectionCallbackGrantIds(): Promise<Set<string>> {
  const rows = await db
    .select({ id: openwebuiConnection.callbackApiKeyId })
    .from(openwebuiConnection)
    .where(isNotNull(openwebuiConnection.callbackApiKeyId));
  return new Set(rows.map((r) => r.id!));
}

export async function listEvalArmOptions(): Promise<EvalArmOptions> {
  const [grants, callbackGrantIds, runtimeModels, [collectionCount]] = await Promise.all([
    listApiKeys(),
    connectionCallbackGrantIds(),
    resolveDeploymentRuntimeModels(),
    db.select({ count: sql<number>`count(*)::int` }).from(collection),
  ]);
  const totalCollections = collectionCount?.count ?? 0;

  const grantOptions = grants
    // Skip revoked keys, keys without the MCP surface (they can't answer), and
    // connection-callback plumbing grants.
    .filter((g) => !g.revokedAt && g.surfaces.includes("mcp") && !callbackGrantIds.has(g.id))
    .map((g) => {
      // Mirror `runtimeToolDefs` gating: retrieval needs a non-empty reachable
      // corpus; the synthesis ladder needs a deployment-default completion
      // model; everything is capability-filtered per grant.
      const reachable = g.collectionIds === null ? totalCollections : g.collectionIds.length;
      let runtimeTools: EvalToolKind[] = [];
      if (reachable > 0) {
        const base: EvalToolKind[] = ["search_knowledge"];
        if (runtimeModels.completionModelId)
          base.push("deep_retrieve", "overview", "deep_research");
        runtimeTools = base.filter((t) => toolKindAllowedByCapabilities(t, g.capabilities));
        // Any grant that can drive a retrieval tool can also host an assistant
        // (host-LLM) arm — it needs no config of its own, just the grant's
        // tool surface.
        if (runtimeTools.length > 0) runtimeTools.push("assistant_chat");
      }
      return {
        id: g.id,
        name: g.name,
        collectionIds: g.collectionIds,
        service: null as EvalGrantOption["service"],
        runtimeTools,
      };
    })
    .filter((g) => g.runtimeTools.length > 0);

  // Service attribution: arm targets are labelled by the owning service, so the
  // run dialog speaks the operator's vocabulary and the raw grant name stays a
  // technical detail.
  const serviceByGrantId = await mapServicesByGrantIds(grantOptions.map((g) => g.id));
  for (const g of grantOptions) {
    const owner = serviceByGrantId.get(g.id);
    if (owner) g.service = { id: owner.id, slug: owner.slug, name: owner.name };
  }

  return { grants: grantOptions };
}

/**
 * Grants for the set-creation "test a grant" picker — exactly the grants that
 * can actually be run as an eval arm (a runtime surface exposing an eval
 * tool, per the grant's capabilities). This keeps the picker consistent with
 * the run dialog and drops noise (keys with no retrieval access).
 */
export async function listEvalSetGrantOptions(): Promise<EvalSetGrantOption[]> {
  // Services first: "evaluate the service" is the default mental model and the
  // channel grant + collections are derived rather than hand-picked.
  const { grants } = await listEvalArmOptions();
  const options = grants.map((g) => ({
    id: g.id,
    name: g.name,
    collectionIds: g.collectionIds,
    service: g.service,
  }));
  return [...options.filter((o) => o.service), ...options.filter((o) => !o.service)];
}
