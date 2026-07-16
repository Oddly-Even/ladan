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
import { listConnections as listOpenWebUiConnections } from "@/lib/openwebui/connection";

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
};

export const INTEGRATIONS: IntegrationDescriptor[] = [
  {
    key: "eneo",
    vendorLabel: "Eneo",
    hubHref: "/integrations/eneo",
    descriptionKey: "eneoDescription",
    listConnections: async () =>
      (await listEneoConnections()).map((c) => ({ id: c.id, label: c.label })),
  },
  {
    key: "openwebui",
    vendorLabel: "OpenWebUI",
    hubHref: "/integrations/openwebui",
    descriptionKey: "openwebuiDescription",
    listConnections: async () =>
      (await listOpenWebUiConnections()).map((c) => ({ id: c.id, label: c.label })),
  },
];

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
