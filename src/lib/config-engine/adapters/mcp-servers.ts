/**
 * MCP-server adapter. Natural key = slug. Spec entries are template-backed
 * servers only (freeform servers no longer exist).
 *
 * Mutable surfaces:
 *   - name + auth (mode + oauth scopes) via `updateMcpServerCommand`;
 *     `parameterValues` via `updateMcpServerParametersCommand`.
 *   - `templateId` (e.g. knowledge → open-eplatform) — swapped IN PLACE via
 *     `updateMcpServerTemplateCommand`, preserving the row id so references
 *     keyed by that id survive the change.
 *
 * Universal endpoints (`kind='universal'`) are auto-provisioned by collection
 * creation, never declared in a spec; the engine excludes them from prune.
 */
import type { AuthzContext } from "@/lib/auth/authz-context";
import {
  createTemplateServerCommand,
  deleteMcpServerCommand,
  listMcpServersCommand,
  updateMcpServerCommand,
  updateMcpServerParametersCommand,
  updateMcpServerTemplateCommand,
} from "@/lib/commands/mcp-servers";
import type { McpServerPublic } from "@/lib/mcp/mcp-servers";
import type { ResolveCtx, ResourceAdapter } from "../resource-adapter";
import { stableEqual } from "../resource-adapter";
import type { SpecMcpServer } from "../spec";

type SpecAuth = NonNullable<SpecMcpServer["auth"]>;

/** Row auth columns → the spec `auth` block (round-trips authMode/requiredScopes). */
function authFromRow(a: McpServerPublic): SpecAuth {
  if (a.authMode === "oauth") return { mode: "oauth", requiredScopes: a.requiredScopes };
  return { mode: a.authMode };
}

/** True when any operator-declared parameterValues key differs from the live row. */
function templateParamsChanged(s: SpecMcpServer, a: McpServerPublic): boolean {
  const want = (s.parameterValues ?? {}) as Record<string, unknown>;
  const have = (a.parameterValues ?? {}) as Record<string, unknown>;
  return Object.keys(want).some((k) => !stableEqual(want[k], have[k]));
}

/** Create a template-backed server from a spec entry. */
function createServer(
  authz: AuthzContext,
  s: SpecMcpServer,
  _ctx: ResolveCtx,
): Promise<McpServerPublic> {
  return createTemplateServerCommand(authz, {
    slug: s.slug,
    name: s.name,
    templateId: s.templateId,
    parameterValues: s.parameterValues,
    toolOverrides: s.toolOverrides,
    auth: s.auth,
  });
}

export const mcpServersAdapter: ResourceAdapter<SpecMcpServer, McpServerPublic> = {
  type: "mcpServers",
  label: "mcp server",

  specKey: (s) => s.slug,
  actualKey: (a) => a.slug,

  // Universal endpoints are auto-provisioned infra (one per embedding model),
  // owned by collection lifecycle — never a spec resource. Exclude them here so
  // export/plan only ever see template-backed rows.
  list: async (authz) => (await listMcpServersCommand(authz)).filter((s) => s.kind !== "universal"),

  fromDb: async (a) => {
    return {
      kind: "template",
      slug: a.slug,
      name: a.name,
      templateId: a.templateId!,
      parameterValues: a.parameterValues ?? {},
      // jsonb column is typed `Record<string, unknown>`; the row was written
      // through the validated overrides schema, so it matches the spec shape.
      toolOverrides: a.toolOverrides as SpecMcpServer["toolOverrides"],
      auth: authFromRow(a),
    };
  },

  diff: (s, a, _ctx) => {
    const out: string[] = [];
    // templateId is swapped IN PLACE (preserving the row id), so references survive.
    if (s.templateId !== a.templateId) out.push("templateId");
    if (s.name !== a.name) out.push("name");

    // Compare only operator-declared parameterValues keys: provisioning
    // default-fills/derives extra keys, so re-applying the same subset is a no-op.
    if (templateParamsChanged(s, a)) out.push("parameterValues");

    // auth is updatable. An omitted spec `auth` means "leave as-is" (keeps
    // re-apply idempotent); an explicit one is enforced.
    if (s.auth !== undefined) {
      if (s.auth.mode !== a.authMode) {
        out.push("auth");
      } else if (s.auth.mode === "oauth") {
        if (!stableEqual(s.auth.requiredScopes ?? null, a.requiredScopes ?? null)) {
          out.push("requiredScopes");
        }
      }
    }
    return out;
  },

  create: (authz, s, ctx) => createServer(authz, s, ctx),

  update: async (authz, s, a) => {
    let updated = await updateMcpServerCommand(authz, a.slug, { name: s.name, auth: s.auth });

    if (s.templateId !== a.templateId) {
      // In-place template swap: rewrites templateId + parameterValues together,
      // preserving the row id.
      updated =
        (await updateMcpServerTemplateCommand(
          authz,
          a.slug,
          s.templateId,
          s.parameterValues,
          s.toolOverrides,
        )) ?? updated;
    } else if (templateParamsChanged(s, a)) {
      // Only an operator-declared parameterValues key changed.
      updated =
        (await updateMcpServerParametersCommand(
          authz,
          a.slug,
          s.parameterValues,
          s.toolOverrides,
        )) ?? updated;
    }
    return updated;
  },

  delete: async (authz, a) => {
    await deleteMcpServerCommand(authz, a.slug);
  },

  isExternallyManaged: (a) => a.externallyManaged,
};
