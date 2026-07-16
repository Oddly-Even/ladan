/**
 * Legacy adoption — classify the live control plane into services that can be
 * imported automatically and grants that need an operator (the migration
 * inbox). Built on the same candidate projection the /services page used
 * before persistent services existed.
 *
 * "Safe to auto-migrate" is deliberately narrow: a served grant with a
 * non-empty explicit collection ceiling, explicit non-privileged capabilities,
 * and exactly one identifiable channel mode. Everything else lands in the
 * inbox with the reason spelled out; the operator narrows the grant and adopts
 * it through one audited operation. Existing deliveries keep working either
 * way — migration never touches tokens, bindings, or endpoints.
 */
import type { Capability } from "@/lib/mcp/tools/capabilities";
import { isExplicitOnlyCapability } from "@/lib/mcp/tools/capabilities";
import type { ServiceCandidate } from "./candidates";
import type { ServiceChannelMode } from "@/lib/schemas/service";

export type MigrationBlockReason =
  /** Unrestricted collection ceiling — must be narrowed first. */
  | "unrestricted"
  /** Carries a privileged control-plane capability (management, …). */
  | "privileged"
  /** Capabilities are implicit (`null`) — the scope was never made explicit. */
  | "implicitCapabilities"
  /** More than one independently live delivery uses the same grant. */
  | "multipleDeliveries";

export type MigrationClassification =
  | { eligible: true; mode: ServiceChannelMode; capabilities: Capability[] }
  | { eligible: false; reasons: MigrationBlockReason[] };

/** Map a candidate's derived channel to the stored channel-mode vocabulary. */
export function candidateChannelMode(candidate: ServiceCandidate): ServiceChannelMode {
  const channel = candidate.channels[0];
  if (!channel) return "direct_mcp";
  switch (channel.type) {
    case "integration":
      return "managed_integration";
    case "chat":
      return "completion_chat";
    case "mcp":
      return "direct_mcp";
  }
}

export function classifyForMigration(
  candidate: ServiceCandidate,
  grantCapabilities: Capability[] | null,
): MigrationClassification {
  const reasons: MigrationBlockReason[] = [];
  if (candidate.unrestricted || candidate.collections.length === 0) {
    reasons.push("unrestricted");
  }
  if (candidate.channels.length !== 1) {
    reasons.push("multipleDeliveries");
  }
  if (grantCapabilities === null) {
    reasons.push("implicitCapabilities");
  } else if (grantCapabilities.some(isExplicitOnlyCapability)) {
    reasons.push("privileged");
  }
  if (reasons.length > 0) return { eligible: false, reasons };
  const capabilities = (grantCapabilities ?? []).filter(
    (capability) => !isExplicitOnlyCapability(capability),
  );
  if (capabilities.length === 0) return { eligible: false, reasons: ["privileged"] };
  return { eligible: true, mode: candidateChannelMode(candidate), capabilities };
}
