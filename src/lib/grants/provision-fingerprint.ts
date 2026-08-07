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
 *   - the channel's runtime endpoint (ref + url + name + credential mode),
 *   - the collection slugs its ceiling reaches, and
 *   - the grant's effective tool kinds,
 * plus the steering system-prompt section (both integrations push it into the
 * model / assistant), and — for OpenWebUI only — the grounded starter chips.
 *
 * Snapshot v2 replaced v1's endpoint LIST with the single channel. Every stored
 * v1 fingerprint therefore reads stale, which is correct: the installed URL
 * really did change, and a re-sync is what repoints the integration.
 */
import { createHash } from "node:crypto";
import { loadApiKeyWithScope, type ApiKeyWithScope } from "@/lib/auth/api-keys";
import { findChannelForGrant } from "@/lib/runtime/resolve";
import { runtimeEndpointFor } from "@/lib/runtime/urls";
import { collectionSlugsByIds } from "@/lib/providers/collections";
import { effectiveToolKindsForApiKey } from "@/lib/mcp/effective-tools";
import { buildAssistantSteeringPrompt } from "@/lib/mcp/steering-prompt";
import { describeScope } from "@/lib/mcp/tools/describe-scope";
import { resolveOpenWebUiContent } from "@/lib/openwebui/content";
import { defaultEneoServerName } from "@/lib/eneo/naming";
import { eneoSteeringHostBase } from "@/lib/eneo/steering-host";
import type { GrantProvisionSnapshot } from "@/lib/db/schema";
import type { GrantTargetBinding, GrantTargetType } from "./target-bindings";

/**
 * The canonical, pre-hash inputs of a downstream push. Persisted on the binding
 * (as `provisioned_snapshot`) so a later drift check can DIFF it, not just detect
 * inequality. Structurally identical to `GrantProvisionSnapshot` (the schema type).
 */
export type ProvisionCanonical = GrantProvisionSnapshot;

/**
 * The grant-independent reads a canonical needs (OpenWebUI's org name — Eneo's
 * block no longer carries one, since the host owns its assistant's identity).
 * Hoisted so a batch drift check loads it once instead of per grant.
 */
type ProvisionContext = {
  owuiOrgName: string | undefined;
};

async function loadProvisionContext(targetTypes: Set<GrantTargetType>): Promise<ProvisionContext> {
  const owui = targetTypes.has("openwebui") ? await resolveOpenWebUiContent() : null;
  return { owuiOrgName: owui?.organizationName };
}

async function buildCanonicalWithContext(
  grant: ApiKeyWithScope,
  targetType: GrantTargetType,
  ctx: ProvisionContext,
): Promise<ProvisionCanonical> {
  // ONE endpoint per grant now: its channel's runtime URL. The credential mode
  // is part of the pushed shape (bearer vs SSO registration), so it
  // canonicalizes too. A grant that is not a service channel has no runtime URL
  // — it can't be provisioned, and its canonical records that plainly.
  const channel = await findChannelForGrant(grant.id);
  const channelCanon = channel
    ? {
        ref: channel.channelRef,
        url: runtimeEndpointFor(channel.channelRef),
        name: channel.serviceName,
        credentialMode: channel.credentialMode,
      }
    : { ref: "", url: "", name: "", credentialMode: "api_key" as const };
  // The ceiling itself, by slug — what used to be implied by which endpoints
  // resolved. Slugs (not ids) so a rebuilt collection with the same slug reads
  // as the same knowledge.
  const collections =
    grant.collectionIds === null ? null : (await collectionSlugsByIds(grant.collectionIds)).sort();
  const toolKinds = [...(await effectiveToolKindsForApiKey(grant.id))].sort();

  const canonical: ProvisionCanonical = {
    v: 2,
    type: targetType,
    channel: channelCanon,
    collections,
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
    // Eneo's block is written INTO an assistant Eneo owns, so it is built from a
    // host descriptor rather than an org name. Only the GRANT-derived half is
    // canonicalized (`eneoSteeringHostBase`): the rest — whether the assistant
    // has its own knowledge attached, and in which mode — is the host's state,
    // not the grant's, and folding it in would both require a network read here
    // and redefine drift as "the remote changed". A re-sync after changing the
    // assistant's knowledge is the documented remedy for that half.
    canonical.steering = buildAssistantSteeringPrompt({
      toolKinds,
      host: eneoSteeringHostBase(defaultEneoServerName(channelCanon.name)),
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
  /** Knowledge spaces in the channel grant's ceiling, by slug. */
  collectionsAdded: string[];
  collectionsRemoved: string[];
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
 * "what changed" the grant page shows next to the sync nudge. Knowledge spaces
 * are keyed by slug, tool kinds and chips by value.
 */
export function diffProvisionCanonical(
  before: ProvisionCanonical,
  after: ProvisionCanonical,
): ProvisionChanges {
  const collections = listDiff(before.collections ?? [], after.collections ?? []);
  const tools = listDiff(before.toolKinds, after.toolKinds);
  const chips = listDiff(before.chips ?? [], after.chips ?? []);
  const steeringBefore = before.steering ?? "";
  const steeringAfter = after.steering ?? "";
  return {
    collectionsAdded: collections.added,
    collectionsRemoved: collections.removed,
    toolsAdded: tools.added,
    toolsRemoved: tools.removed,
    chipsAdded: chips.added,
    chipsRemoved: chips.removed,
    steeringChanged: steeringBefore !== steeringAfter,
    steeringBefore,
    steeringAfter,
  };
}
