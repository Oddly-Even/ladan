/**
 * System mounts — the code-registered `/mcp/{slug}` surfaces that used to be
 * seeded `mcp_server` rows (`management`, `grounding`). A mount has no DB row:
 * its slug, surface identity, tools, and exposure defaults are all code, so a
 * deployment can never lose or misconfigure its control plane. Migration 0163
 * moved the grounding row's operator-editable parameters into
 * `instance_settings` (edited under Inställningar) and deleted both rows.
 *
 * Resolution precedence: `resolveMcpServerForRequest` checks mounts BEFORE the
 * `mcp_server` lookup, so a row with the same slug can never shadow a mount.
 * Both mounts authenticate exactly like an `api_key`-mode endpoint — any
 * mcp-surface grant may present its bearer, and what it then sees is its own
 * capability ceiling (`management` is explicit-only, so only deliberately
 * scoped grants reach those tools).
 *
 * The surface ids are stable, deployment-independent UUIDs: usage events and
 * audit rows attribute to them the way they attributed to the seeded rows'
 * random ids before, but now the id also survives reinstalls.
 *
 * Source: docs/runtime-endpoint.md (the consolidation), docs/management-mcp.md.
 */
import { MANAGEMENT_OPS } from "@/lib/mcp/tools/management/registry";
import { buildToolDefinitions } from "@/lib/mcp/templates/materialize";
import type { TemplateToolDef } from "@/lib/mcp/templates/types";
import type { CreateMcpServerOptions } from "@/lib/mcp/server";
import type { ExposureMode, ExposureSettings } from "@/lib/mcp/exposure";
import { loadInstanceSettingsRow } from "@/lib/instance-settings/store";
import { defaultInstanceTimezone } from "@/lib/instance-settings/defaults";

export type SystemMount = {
  slug: string;
  name: string;
  /** Stable surface id (`ToolContext.mcpServerId`) — attribution + storage keys. */
  surfaceId: string;
  resolveTools: NonNullable<CreateMcpServerOptions["resolveTools"]>;
  /** Server-side exposure default when the client sends no `?tools=`. */
  exposureFor: (requested: ExposureMode[] | null) => ExposureSettings;
};

export const MANAGEMENT_MOUNT_SURFACE_ID = "00000000-0000-0000-0000-00000000000a";
export const GROUNDING_MOUNT_SURFACE_ID = "00000000-0000-0000-0000-00000000000b";

const managementMount: SystemMount = {
  slug: "management",
  name: "Management",
  surfaceId: MANAGEMENT_MOUNT_SURFACE_ID,
  resolveTools: async (ctx, toolDeps) => {
    const defs: TemplateToolDef[] = MANAGEMENT_OPS.map((op) => ({
      kind: "management_op" as const,
      op: op.name,
      name: op.name,
      // No explicit title: the builder resolves the deployment-locale default
      // (management-titles.ts), falling back to the registry's English title.
      description: op.description,
    }));
    return buildToolDefinitions(defs, ctx, toolDeps, {
      scopeSuffix: "",
      overrideFor: () => undefined,
    });
  },
  // The surface is large, so discovery is the default; two orientation tools
  // stay pinned so a fresh session isn't empty. Same defaults the management
  // template's `discoveryConfig` declared.
  exposureFor: (requested) => ({
    modes: requested ?? ["discovery"],
    pinned: ["list_collections", "list_mcp_servers"],
  }),
};

const groundingMount: SystemMount = {
  slug: "grounding",
  name: "Chat grounding",
  surfaceId: GROUNDING_MOUNT_SURFACE_ID,
  resolveTools: async (ctx, toolDeps) => {
    // Operator-editable values live in `instance_settings` (the row, not the
    // resolved defaults, so an unset name stays blank rather than becoming the
    // generic default — the tool omits blank lines).
    const row = await loadInstanceSettingsRow();
    const defs: TemplateToolDef[] = [
      {
        kind: "grounding",
        organizationName: row.instanceName?.trim() ?? "",
        language: row.defaultLocale === "en" ? "en-US" : "sv-SE",
        timezone: row.timezone?.trim() || defaultInstanceTimezone(),
        ...(row.groundingExtraContext?.trim() ? { extraContext: row.groundingExtraContext } : {}),
        descriptionOverride: { enabled: false, helperGeneration: false },
      },
    ];
    return buildToolDefinitions(defs, ctx, toolDeps, {
      scopeSuffix: "",
      overrideFor: () => undefined,
    });
  },
  exposureFor: (requested) => ({ modes: requested ?? ["flat"], pinned: [] }),
};

const MOUNTS: ReadonlyMap<string, SystemMount> = new Map(
  [managementMount, groundingMount].map((mount) => [mount.slug, mount]),
);

export function getSystemMount(slug: string): SystemMount | null {
  return MOUNTS.get(slug) ?? null;
}

export function listSystemMounts(): SystemMount[] {
  return [...MOUNTS.values()];
}
