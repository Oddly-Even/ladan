/**
 * Drift detection for a provisioned grant (the "option B" of the sync design).
 *
 * Provisioning is push-once: when a grant is later edited (its collections,
 * capabilities, or surfaces change), the downstream target (an OpenWebUI model /
 * an Eneo space) keeps the configuration from the last push and silently goes
 * stale. To surface that, every provision records a FINGERPRINT of the exact
 * grant-derived inputs it pushed; recomputing the fingerprint from the grant's
 * current state and comparing reveals whether a re-sync is needed.
 *
 * The fingerprint is a pure function of the grant — never the live downstream
 * state — so the same helper produces the value to STORE at provision time and
 * the value to COMPARE at view time, and the two can never drift apart by
 * construction. The inputs are exactly what the provisioners push:
 *   - the resolved tool-server endpoints (slug + url + name), and
 *   - the grant's effective tool kinds,
 * plus the steering system-prompt section (both integrations push it into the
 * model / assistant), and — for OpenWebUI only — the grounded starter chips.
 */
import { createHash } from "node:crypto";
import { loadApiKeyWithScope, type ApiKeyWithScope } from "@/lib/auth/api-keys";
import { listMcpServers } from "@/lib/mcp/mcp-servers";
import { resolveGrantConnections } from "@/lib/mcp/grant-connections";
import { integrationEndpointAuthModes } from "@/lib/integrations/registry";
import { effectiveToolKindsForApiKey } from "@/lib/mcp/effective-tools";
import { buildAssistantSteeringPrompt } from "@/lib/mcp/steering-prompt";
import { describeScope } from "@/lib/mcp/tools/describe-scope";
import { resolveOpenWebUiContent } from "@/lib/openwebui/content";
import { resolveOrgContext } from "@/lib/openwebui/defaults";
import type { GrantProvisionSnapshot } from "@/lib/db/schema";
import type { GrantTargetBinding, GrantTargetType } from "./target-bindings";

/**
 * The canonical, pre-hash inputs of a downstream push. Persisted on the binding
 * (as `provisioned_snapshot`) so a later drift check can DIFF it, not just detect
 * inequality. Structurally identical to `GrantProvisionSnapshot` (the schema type).
 */
export type ProvisionCanonical = GrantProvisionSnapshot;

/**
 * The grant-independent reads a canonical needs (the endpoint registry + each
 * vendor's org name). Hoisted so a batch drift check loads them once instead of
 * per grant.
 */
type ProvisionContext = {
  servers: Awaited<ReturnType<typeof listMcpServers>>;
  owuiOrgName: string | undefined;
  eneoOrgName: string | undefined;
};

async function loadProvisionContext(targetTypes: Set<GrantTargetType>): Promise<ProvisionContext> {
  const [servers, owui, eneo] = await Promise.all([
    listMcpServers(),
    targetTypes.has("openwebui") ? resolveOpenWebUiContent() : null,
    targetTypes.has("eneo") ? resolveOrgContext() : null,
  ]);
  return {
    servers,
    owuiOrgName: owui?.organizationName,
    eneoOrgName: eneo ? eneo.organizationName || undefined : undefined,
  };
}

async function buildCanonicalWithContext(
  grant: ApiKeyWithScope,
  targetType: GrantTargetType,
  ctx: ProvisionContext,
): Promise<ProvisionCanonical> {
  const { endpoints } = await resolveGrantConnections(
    { collectionIds: grant.collectionIds, capabilities: grant.capabilities },
    ctx.servers,
  );
  // Only the endpoints the target's provisioner actually registers fingerprint
  // (the vendor adapter declares which auth modes it can consume). The auth
  // mode is part of the pushed shape (bearer vs SSO registration), so it
  // canonicalizes too.
  const supportedModes = integrationEndpointAuthModes(targetType);
  const endpointCanon = endpoints
    .filter((e) => supportedModes.includes(e.authMode))
    .map((e) => ({ slug: e.slug, url: e.mcpUrl, name: e.name, authMode: e.authMode }))
    .sort((a, b) => a.slug.localeCompare(b.slug));
  const toolKinds = [...(await effectiveToolKindsForApiKey(grant.id))].sort();

  const canonical: ProvisionCanonical = {
    v: 1,
    type: targetType,
    endpoints: endpointCanon,
    toolKinds,
  };

  // Both integrations push a steering system-prompt section (tailored to the exact
  // tool kinds + org name) into the model / assistant, so it fingerprints for both
  // — computed from the SAME org-name source each provisioner uses. OpenWebUI
  // additionally pushes grounded starter chips drawn from the collections' example
  // questions; Eneo does not, so chips fingerprint only for OWUI.
  if (targetType === "openwebui") {
    canonical.steering = buildAssistantSteeringPrompt({
      toolKinds,
      orgName: ctx.owuiOrgName,
    });
    const spaces = await describeScope(grant.collectionIds ?? []);
    canonical.chips = [...new Set(spaces.flatMap((s) => s.example_questions))].sort();
  } else if (targetType === "eneo") {
    canonical.steering = buildAssistantSteeringPrompt({
      toolKinds,
      orgName: ctx.eneoOrgName,
    });
  }

  return canonical;
}

/**
 * Build the grant-derived inputs that shape the downstream push for `targetType`.
 * Returns null when the grant no longer exists. Deterministic: lists are sorted
 * so a pure reordering never reads as drift.
 */
export async function buildProvisionCanonical(
  apiKeyId: string,
  targetType: GrantTargetType,
): Promise<ProvisionCanonical | null> {
  const grant = await loadApiKeyWithScope(apiKeyId);
  if (!grant) return null;
  const ctx = await loadProvisionContext(new Set([targetType]));
  return buildCanonicalWithContext(grant, targetType, ctx);
}

/**
 * Batched drift check: apiKeyId → stale, loading the shared context once. The
 * per-grant stale rule matches `getProvisionDriftCommand`: a recomputed
 * fingerprint that differs from the stored one (a null STORED fingerprint —
 * pre-fingerprinting binding — therefore reads as stale); a vanished grant
 * reads as not-stale (nothing to push).
 */
export async function computeDriftForBindings(
  bindings: GrantTargetBinding[],
): Promise<Map<string, boolean>> {
  if (bindings.length === 0) return new Map();
  const ctx = await loadProvisionContext(new Set(bindings.map((b) => b.targetType)));
  const entries = await Promise.all(
    bindings.map(async (binding): Promise<[string, boolean]> => {
      const grant = await loadApiKeyWithScope(binding.apiKeyId);
      if (!grant) return [binding.apiKeyId, false];
      const canonical = await buildCanonicalWithContext(grant, binding.targetType, ctx);
      return [binding.apiKeyId, fingerprintCanonical(canonical) !== binding.provisionedFingerprint];
    }),
  );
  return new Map(entries);
}

/** The fingerprint (sha256 hex) of a canonical — the stored/compared drift key. */
export function fingerprintCanonical(canonical: ProvisionCanonical): string {
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/**
 * Hash the grant-derived inputs that shape the downstream push for `targetType`.
 * Returns null when the grant no longer exists. The drift key the binding stores.
 */
export async function computeProvisionFingerprint(
  apiKeyId: string,
  targetType: GrantTargetType,
): Promise<string | null> {
  const canonical = await buildProvisionCanonical(apiKeyId, targetType);
  return canonical ? fingerprintCanonical(canonical) : null;
}

/** A field-level diff of two canonicals — what a re-sync would change downstream. */
export type ProvisionChanges = {
  /** Tool-server endpoints by display name. */
  endpointsAdded: string[];
  endpointsRemoved: string[];
  /** Effective tool kinds (raw kind ids). */
  toolsAdded: string[];
  toolsRemoved: string[];
  /** OpenWebUI starter chips (example questions). */
  chipsAdded: string[];
  chipsRemoved: string[];
  /** Steering system-prompt section, for a word-level before/after diff. */
  steeringChanged: boolean;
  steeringBefore: string;
  steeringAfter: string;
};

function listDiff(before: string[], after: string[]): { added: string[]; removed: string[] } {
  const b = new Set(before);
  const a = new Set(after);
  return {
    added: after.filter((x) => !b.has(x)),
    removed: before.filter((x) => !a.has(x)),
  };
}

/**
 * Diff the provisioned snapshot against the grant's current canonical — the
 * "what changed" the grant page shows next to the sync nudge. Endpoints are keyed
 * by name (what the operator recognizes); tool kinds and chips by value.
 */
export function diffProvisionCanonical(
  before: ProvisionCanonical,
  after: ProvisionCanonical,
): ProvisionChanges {
  const endpoints = listDiff(
    before.endpoints.map((e) => e.name),
    after.endpoints.map((e) => e.name),
  );
  const tools = listDiff(before.toolKinds, after.toolKinds);
  const chips = listDiff(before.chips ?? [], after.chips ?? []);
  const steeringBefore = before.steering ?? "";
  const steeringAfter = after.steering ?? "";
  return {
    endpointsAdded: endpoints.added,
    endpointsRemoved: endpoints.removed,
    toolsAdded: tools.added,
    toolsRemoved: tools.removed,
    chipsAdded: chips.added,
    chipsRemoved: chips.removed,
    steeringChanged: steeringBefore !== steeringAfter,
    steeringBefore,
    steeringAfter,
  };
}
