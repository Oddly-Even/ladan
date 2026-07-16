import type { AuthzContext } from "@/lib/auth/authz-context";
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
