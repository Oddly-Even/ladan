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
import { loadApiKeyWithScope } from "@/lib/auth/api-keys";
import { listMcpServers } from "@/lib/mcp/mcp-servers";
import { resolveGrantConnections } from "@/lib/mcp/grant-connections";
import { effectiveToolKindsForApiKey } from "@/lib/mcp/effective-tools";
import { buildAssistantSteeringPrompt } from "@/lib/mcp/steering-prompt";
import { describeScope } from "@/lib/mcp/tools/describe-scope";
import { resolveOpenWebUiContent } from "@/lib/openwebui/content";
import { resolveOrgContext } from "@/lib/openwebui/defaults";
import type { GrantTargetType } from "./target-bindings";

/**
 * Hash the grant-derived inputs that shape the downstream push for `targetType`.
 * Returns null when the grant no longer exists. Deterministic: lists are sorted
 * so a pure reordering never reads as drift.
 */
export async function computeProvisionFingerprint(
  apiKeyId: string,
  targetType: GrantTargetType,
): Promise<string | null> {
  const grant = await loadApiKeyWithScope(apiKeyId);
  if (!grant) return null;

  const servers = await listMcpServers();
  const { endpoints } = await resolveGrantConnections(
    { collectionIds: grant.collectionIds, capabilities: grant.capabilities },
    servers,
  );
  const endpointCanon = endpoints
    .map((e) => ({ slug: e.slug, url: e.mcpUrl, name: e.name }))
    .sort((a, b) => a.slug.localeCompare(b.slug));
  const toolKinds = [...(await effectiveToolKindsForApiKey(apiKeyId))].sort();

  const canonical: Record<string, unknown> = {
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
    const content = await resolveOpenWebUiContent();
    canonical.steering = buildAssistantSteeringPrompt({
      toolKinds,
      orgName: content.organizationName,
    });
    const spaces = await describeScope(grant.collectionIds);
    canonical.chips = [...new Set(spaces.flatMap((s) => s.example_questions))].sort();
  } else if (targetType === "eneo") {
    const org = await resolveOrgContext();
    canonical.steering = buildAssistantSteeringPrompt({
      toolKinds,
      orgName: org.organizationName || undefined,
    });
  }

  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}
