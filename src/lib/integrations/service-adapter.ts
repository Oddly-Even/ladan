import type { AuthzContext } from "@/lib/auth/authz-context";
import type { GrantEndpointAuthMode } from "@/lib/mcp/grant-connections";
import type { ProvisionGrantTarget } from "@/lib/schemas/provisioning";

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
  accessBoundaryGuidance(target: ProvisionGrantTarget): ServiceAccessBoundaryGuidance | null;
};
