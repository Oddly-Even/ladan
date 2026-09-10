/**
 * The integration registry — the ONE place that knows which chat-tool
 * integrations this deployment can pair with. Every chain surface that shows
 * "tools" (Översikt's chain state, Flöde's tools lane, the /integrations hub)
 * derives its integration list from here, so adding integration #3 means one
 * new descriptor + its vendor module — not a sweep across the chain surfaces.
 *
 * Per project posture the descriptors stay vendor-neutral metadata: the
 * vendor-specific machinery lives in each integration's own module
 * (`src/lib/eneo/`, `src/lib/openwebui/`); this file only aggregates.
 */
import { listConnections as listEneoConnections } from "@/lib/eneo/connection";
import { eneoServiceAdapter } from "@/lib/eneo/service-adapter";
import { listConnections as listOpenWebUiConnections } from "@/lib/openwebui/connection";
import { openwebuiServiceAdapter } from "@/lib/openwebui/service-adapter";
import type { AuthzContext } from "@/lib/auth/authz-context";
import type { ProvisionGrantTarget } from "@/lib/schemas/provisioning";
import type {
  ServiceAccessBoundaryGuidance,
  ServiceDestinationOption,
  ServiceIntegrationAdapter,
  ServiceLaunchTarget,
} from "@/lib/integrations/service-adapter";

export type IntegrationConnection = { id: string; label: string };

export type IntegrationDescriptor = {
  /** Stable key — matches `grant_target_binding.target_type`. */
  key: "eneo" | "openwebui";
  /** Vendor display name (a proper noun, never translated). */
  vendorLabel: string;
  /** The pairing/manage page under /integrations. */
  hubHref: string;
  /** i18n key under `IntegrationsHub` for the hub card's description line. */
  descriptionKey: string;
  listConnections: () => Promise<IntegrationConnection[]>;
  serviceAdapter?: ServiceIntegrationAdapter;
};

export const INTEGRATIONS: IntegrationDescriptor[] = [
  {
    key: "eneo",
    vendorLabel: "Eneo",
    hubHref: "/integrations/eneo",
    descriptionKey: "eneoDescription",
    serviceAdapter: eneoServiceAdapter,
    listConnections: async () =>
      (await listEneoConnections()).map((c) => ({ id: c.id, label: c.label })),
  },
  {
    key: "openwebui",
    vendorLabel: "OpenWebUI",
    hubHref: "/integrations/openwebui",
    descriptionKey: "openwebuiDescription",
    serviceAdapter: openwebuiServiceAdapter,
    listConnections: async () =>
      (await listOpenWebUiConnections()).map((c) => ({ id: c.id, label: c.label })),
  },
];

/** The /integrations manage page for a persisted target's vendor, or null. */
export function integrationHubHref(targetType: string): string | null {
  return INTEGRATIONS.find((integration) => integration.key === targetType)?.hubHref ?? null;
}

/** Every integration's connections, in registry order. */
export async function listAllIntegrationConnections(): Promise<
  { integration: IntegrationDescriptor; connections: IntegrationConnection[] }[]
> {
  return Promise.all(
    INTEGRATIONS.map(async (integration) => ({
      integration,
      connections: await integration.listConnections(),
    })),
  );
}

function integrationForTarget(target: ProvisionGrantTarget): IntegrationDescriptor | undefined {
  return INTEGRATIONS.find((integration) => integration.key === target.type);
}

export async function discoverServiceDestinations(
  authz: AuthzContext,
  integrationKey: IntegrationDescriptor["key"],
  connectionId: string,
): Promise<ServiceDestinationOption[]> {
  const adapter = INTEGRATIONS.find(
    (integration) => integration.key === integrationKey,
  )?.serviceAdapter;
  if (!adapter) return [];
  return adapter.discoverDestinations(authz, connectionId);
}

export async function discoverServiceUserSurfaces(
  authz: AuthzContext,
  integrationKey: IntegrationDescriptor["key"],
  connectionId: string,
  destinationId: string,
): Promise<ServiceDestinationOption[]> {
  const adapter = INTEGRATIONS.find(
    (integration) => integration.key === integrationKey,
  )?.serviceAdapter;
  if (!adapter) return [];
  return adapter.discoverUserSurfaces(authz, connectionId, destinationId);
}

/**
 * The service adapter for a binding's target type, or null when the
 * integration has none. The upstream probe goes through this rather than
 * branching on the vendor at the call site.
 */
export function serviceAdapterFor(
  key: IntegrationDescriptor["key"],
): NonNullable<IntegrationDescriptor["serviceAdapter"]> | null {
  return INTEGRATIONS.find((integration) => integration.key === key)?.serviceAdapter ?? null;
}

/**
 * Whether a target's vendor needs a separately picked end-user surface — the
 * command's assistant gate reads this instead of hardcoding vendor checks.
 */
export function serviceUserSurfaceRequirement(
  target: ProvisionGrantTarget,
): "required-unless-overridden" | "implicit" {
  return integrationForTarget(target)?.serviceAdapter?.userSurface ?? "implicit";
}

/** Whether the chosen target already reaches a person (vendor-decided). */
export function serviceTargetHasUserSurface(target: ProvisionGrantTarget): boolean {
  return integrationForTarget(target)?.serviceAdapter?.hasUserSurface(target) ?? true;
}

/**
 * The Ladan endpoint auth modes an integration's vendor can authenticate
 * against, by registry key. Defaults to static-bearer-only when the
 * integration has no adapter.
 */
export function integrationEndpointAuthModes(
  key: IntegrationDescriptor["key"],
): ReadonlyArray<"api_key" | "oauth" | "enterprise_oauth"> {
  return (
    INTEGRATIONS.find((integration) => integration.key === key)?.serviceAdapter
      ?.endpointAuthModes ?? ["api_key"]
  );
}

/** As `integrationEndpointAuthModes`, resolved from a persisted target. */
export function serviceEndpointAuthModes(
  target: ProvisionGrantTarget,
): ReadonlyArray<"api_key" | "oauth" | "enterprise_oauth"> {
  return integrationEndpointAuthModes(target.type);
}

/** The vendor page holding the switch for a target's surface, if the vendor has one. */
export async function resolveServiceSurfaceSettingsHref(
  target: ProvisionGrantTarget,
): Promise<string | null> {
  const adapter = integrationForTarget(target)?.serviceAdapter;
  return adapter?.resolveSurfaceSettingsHref ? adapter.resolveSurfaceSettingsHref(target) : null;
}

export function resolveServiceAccessBoundaryGuidance(
  target: ProvisionGrantTarget,
): ServiceAccessBoundaryGuidance | null {
  return integrationForTarget(target)?.serviceAdapter?.accessBoundaryGuidance(target) ?? null;
}

/**
 * Resolve the operator's launch action from the generic persisted target.
 * Vendor route knowledge stays in the integration layer, never in Services.
 * The target is persisted JSON and crosses schema versions (dev databases
 * especially) — adapters must treat missing nested fields as "no launch
 * action", never crash the service page.
 */
export async function resolveServiceLaunchTarget(
  target: ProvisionGrantTarget,
): Promise<ServiceLaunchTarget | null> {
  return integrationForTarget(target)?.serviceAdapter?.resolveLaunchTarget(target) ?? null;
}
