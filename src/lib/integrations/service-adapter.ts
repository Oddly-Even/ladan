import type { AuthzContext } from "@/lib/auth/authz-context";
import type { GrantEndpointAuthMode } from "@/lib/mcp/grant-connections";
import type { ProvisionGrantTarget } from "@/lib/schemas/provisioning";
import type { ProbeExtraAttachments, ProbeProvisionedTarget } from "./upstream-status";

export type ServiceDestinationOption = { id: string; name: string };

export type ServiceLaunchTarget = {
  href: string;
  kind: "test" | "open-space" | "open";
};

export type ServiceAccessBoundaryGuidance = {
  kind: "external-membership" | "local-policy";
  /** Translation key interpreted by the operator surface. */
  messageKey: string;
};

/**
 * Vendor-owned hooks needed by the Service operator journey. The Service
 * domain persists only generic targets and presentation metadata.
 */
export type ServiceIntegrationAdapter = {
  /**
   * Whether the vendor needs a separate end-user surface picked on top of the
   * destination: `required-unless-overridden` (Eneo — a space alone has no
   * chat surface, so an assistant is required unless the operator explicitly
   * opts into space-only) or `implicit` (OpenWebUI — the model IS the surface).
   */
  userSurface: "required-unless-overridden" | "implicit";
  /**
   * Whether this target, as chosen, already reaches a person: an Eneo space
   * with an assistant picked, every user's personal chat, or an OpenWebUI
   * model. Consulted only when `userSurface` is `required-unless-overridden`.
   */
  hasUserSurface(target: ProvisionGrantTarget): boolean;
  /**
   * Ladan endpoint auth modes this vendor's tool-server wiring can consume:
   * `api_key` for a stored static bearer; `enterprise_oauth` when the vendor
   * brokers per-user tokens against Ladan's embedded AS (Eneo SSO). The
   * publish pre-flight rejects a service whose endpoints all fall outside
   * this set — before a channel grant is minted.
   */
  endpointAuthModes: ReadonlyArray<GrantEndpointAuthMode>;
  discoverDestinations(
    authz: AuthzContext,
    connectionId: string,
  ): Promise<ServiceDestinationOption[]>;
  discoverUserSurfaces(
    authz: AuthzContext,
    connectionId: string,
    destinationId: string,
  ): Promise<ServiceDestinationOption[]>;
  resolveLaunchTarget(target: ProvisionGrantTarget): Promise<ServiceLaunchTarget | null>;
  /**
   * Where the vendor's own switch for this target's surface lives — the page
   * an admin opens to remedy `surface_disabled` (Eneo's personal-assistant
   * configuration). Omit when the vendor has no such switch.
   */
  resolveSurfaceSettingsHref?(target: ProvisionGrantTarget): Promise<string | null>;
  accessBoundaryGuidance(target: ProvisionGrantTarget): ServiceAccessBoundaryGuidance | null;
  /**
   * Read the destination back: is what we provisioned still there? Answers the
   * question drift detection deliberately cannot (see `upstream-status.ts`) —
   * somebody removing Ladan's MCP server in the vendor's own UI changes nothing
   * about the grant, so only a read of the remote surfaces it.
   *
   * Classify failures instead of throwing: an unreachable host is a legitimate
   * result, not an exception for the caller to interpret.
   */
  probeProvisionedTarget: ProbeProvisionedTarget;
  /**
   * The inverse sweep — where ELSE is the provisioned server attached? A
   * vendor without a way (or a reason) to answer omits the hook; the upstream
   * surface then simply never raises `extra_attachments` for its bindings.
   * Runs only on the operator's explicit re-check, never on page render.
   */
  probeExtraAttachments?: ProbeExtraAttachments;
};
