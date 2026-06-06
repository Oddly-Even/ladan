/**
 * MCP-server adapter. Natural key = slug. One spec entry is a discriminated
 * union over `kind` (freeform / template / unified), reconstructed from the row:
 * `templateId != null` ⇒ template, `members != null` ⇒ unified, else freeform.
 *
 * Mutable surfaces by kind:
 *   - freeform/template — name + auth (mode + oauth scopes) via
 *     `updateMcpServerCommand`; template `parameterValues` via
 *     `updateMcpServerParametersCommand`. Freeform tools: only ADDING a missing
 *     tool is supported on update (renames/config edits/removals out of scope).
 *   - template `templateId` (e.g. knowledge → open-eplatform) — swapped IN PLACE
 *     via `updateMcpServerTemplateCommand`, preserving the row id so api-key
 *     scopes and gateway memberships keyed by that id survive the change.
 *   - unified — members + discoveryConfig via `updateUnifiedMembersCommand`.
 *   - `kind` is IMMUTABLE on apply (a different server type can't be reshaped in
 *     place, and a delete+recreate would orphan references) — it's a plan error.
 *
 * Collection-paired de-dupe (a slug owned by a collection's `mcpExposure`) is
 * handled by the engine, not here.
 */
import type { AuthzContext } from "@/lib/auth/authz-context";
import {
  addToolCommand,
  createMcpServerCommand,
  createTemplateServerCommand,
  createUnifiedServerCommand,
  deleteMcpServerCommand,
  listMcpServersCommand,
  listToolsCommand,
  updateMcpServerCommand,
  updateMcpServerParametersCommand,
  updateMcpServerTemplateCommand,
  updateUnifiedMembersCommand,
} from "@/lib/commands/mcp-servers";
import { listToolsForMcpServer, type McpServerPublic } from "@/lib/mcp/mcp-servers";
import type { ResolveCtx, ResourceAdapter } from "../resource-adapter";
import { stableEqual } from "../resource-adapter";
import type { SpecMcpServer } from "../spec";

type Kind = SpecMcpServer["kind"];
type SpecAuth = NonNullable<SpecMcpServer["auth"]>;
type SpecTemplate = Extract<SpecMcpServer, { kind: "template" }>;

function kindOf(a: McpServerPublic): Kind {
  if (a.templateId != null) return "template";
  if (a.members != null) return "unified";
  return "freeform";
}

/** Row auth columns → the spec `auth` block (round-trips authMode/requiredScopes). */
function authFromRow(a: McpServerPublic): SpecAuth {
  if (a.authMode === "oauth") return { mode: "oauth", requiredScopes: a.requiredScopes };
  return { mode: a.authMode };
}

/** True when any operator-declared parameterValues key differs from the live row. */
function templateParamsChanged(s: SpecTemplate, a: McpServerPublic): boolean {
  const want = (s.parameterValues ?? {}) as Record<string, unknown>;
  const have = (a.parameterValues ?? {}) as Record<string, unknown>;
  return Object.keys(want).some((k) => !stableEqual(want[k], have[k]));
}

/** Create a server from a spec entry, dispatching on kind. Shared by create + replace. */
function createServer(
  authz: AuthzContext,
  s: SpecMcpServer,
  ctx: ResolveCtx,
): Promise<McpServerPublic> {
  if (s.kind === "template") {
    return createTemplateServerCommand(authz, {
      slug: s.slug,
      name: s.name,
      templateId: s.templateId,
      parameterValues: s.parameterValues,
      toolOverrides: s.toolOverrides,
      auth: s.auth,
    });
  }
  if (s.kind === "unified") {
    return createUnifiedServerCommand(authz, {
      slug: s.slug,
      name: s.name,
      members: s.members.map((m) => ({
        serverId: ctx.mcpServerIdBySlug(m.server),
        prefix: m.prefix,
      })),
      discoveryConfig: s.discoveryConfig ?? null,
      auth: s.auth,
    });
  }
  return (async () => {
    const created = await createMcpServerCommand(authz, {
      slug: s.slug,
      name: s.name,
      auth: s.auth,
    });
    for (const t of s.tools) {
      await addToolCommand(authz, created.id, {
        toolKind: t.toolKind,
        toolName: t.toolName,
        description: t.description,
        config: { collectionIds: t.collections.map((slug) => ctx.collectionIdBySlug(slug)) },
      });
    }
    return created;
  })();
}

export const mcpServersAdapter: ResourceAdapter<SpecMcpServer, McpServerPublic> = {
  type: "mcpServers",
  label: "mcp server",

  specKey: (s) => s.slug,
  actualKey: (a) => a.slug,

  list: (authz) => listMcpServersCommand(authz),

  fromDb: async (a, ctx) => {
    const kind = kindOf(a);
    const auth = authFromRow(a);
    if (kind === "template") {
      return {
        kind: "template",
        slug: a.slug,
        name: a.name,
        ...(a.description ? { description: a.description } : {}),
        templateId: a.templateId!,
        parameterValues: a.parameterValues ?? {},
        // jsonb column is typed `Record<string, unknown>`; the row was written
        // through the validated overrides schema, so it matches the spec shape.
        toolOverrides: a.toolOverrides as SpecTemplate["toolOverrides"],
        auth,
      };
    }
    if (kind === "unified") {
      return {
        kind: "unified",
        slug: a.slug,
        name: a.name,
        members: (a.members ?? [])
          .map((m) => ({ server: ctx.mcpServerSlugById(m.serverId), prefix: m.prefix }))
          .filter((m): m is { server: string; prefix: string } => Boolean(m.server)),
        discoveryConfig: a.discoveryConfig,
        auth,
      };
    }
    // Freeform: enumerate the server's tools so export round-trips them. Uses
    // the service lister directly (export is already authz-gated at the op).
    const liveTools = await listToolsForMcpServer(a.id);
    const tools = liveTools
      .map((t) => {
        const collections = ((t.config as { collectionIds?: string[] }).collectionIds ?? [])
          .map((id) => ctx.collectionSlugById(id))
          .filter((slug): slug is string => Boolean(slug));
        return {
          toolKind: "search_knowledge" as const,
          toolName: t.toolName,
          ...(t.description ? { description: t.description } : {}),
          collections,
        };
      })
      // A tool whose collections can't resolve to slugs can't be represented in
      // the spec (collections is min(1)) — drop it rather than emit an invalid entry.
      .filter((t) => t.collections.length > 0);
    return {
      kind: "freeform",
      slug: a.slug,
      name: a.name,
      ...(a.description ? { description: a.description } : {}),
      tools,
      auth,
    };
  },

  diff: (s, a, ctx) => {
    const liveKind = kindOf(a);
    // kind can't be reshaped in place (different columns + create-time validation),
    // and a delete+recreate would orphan api-key scopes + gateway members → plan error.
    if (s.kind !== liveKind) {
      throw new Error(
        `mcp server ${a.slug}: kind is immutable on apply (spec=${s.kind}, live=${liveKind}) — delete and recreate it to change kind (its api-key scopes and gateway memberships will not carry over)`,
      );
    }

    const out: string[] = [];
    // templateId is swapped IN PLACE (preserving the row id), so references survive.
    if (s.kind === "template" && s.templateId !== a.templateId) out.push("templateId");
    if (s.name !== a.name) out.push("name");

    if (s.kind === "unified") {
      const want = s.members.map((m) => ({
        serverId: ctx.mcpServerIdBySlug(m.server),
        prefix: m.prefix,
      }));
      const have = a.members ?? [];
      if (!stableEqual(want, have)) out.push("members");
      if (!stableEqual(s.discoveryConfig ?? null, a.discoveryConfig ?? null))
        out.push("discoveryConfig");
      // Unified auth is not updatable in place (the unified update command only
      // touches members/discovery), so it's not diffed here.
      return out;
    }

    // Compare only operator-declared parameterValues keys: provisioning
    // default-fills/derives extra keys, so re-applying the same subset is a no-op.
    if (s.kind === "template" && templateParamsChanged(s, a)) out.push("parameterValues");

    // Description (freeform/template): omitted ⇒ leave as-is (idempotent).
    if ((s.description ?? a.description) !== a.description) out.push("description");

    // freeform/template: auth is updatable. An omitted spec `auth` means "leave
    // as-is" (keeps re-apply idempotent); an explicit one is enforced.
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

  create: async (authz, s, ctx) => {
    const created = await createServer(authz, s, ctx);
    // freeform/template description isn't a create-command field on every path;
    // set it in one place post-create when present.
    if (s.kind !== "unified" && s.description) {
      return updateMcpServerCommand(authz, s.slug, { description: s.description });
    }
    return created;
  },

  update: async (authz, s, a, ctx) => {
    // kind changes are rejected in diff() (plan error), so here s.kind === kindOf(a).
    if (s.kind === "unified") {
      return updateUnifiedMembersCommand(authz, a.slug, {
        members: s.members.map((m) => ({
          serverId: ctx.mcpServerIdBySlug(m.server),
          prefix: m.prefix,
        })),
        discoveryConfig: s.discoveryConfig ?? null,
      });
    }

    // freeform/template: name + description + auth (undefined description ⇒ leave).
    let updated = await updateMcpServerCommand(authz, a.slug, {
      name: s.name,
      description: s.description,
      auth: s.auth,
    });

    if (s.kind === "template") {
      if (s.templateId !== a.templateId) {
        // In-place template swap: rewrites templateId + parameterValues together,
        // preserving the row id (and its api-key scopes + gateway memberships).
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
    }

    // Freeform: add any tool present in the spec but missing live. Renames,
    // config edits, and deletions are out of scope (see risks).
    if (s.kind === "freeform" && s.tools.length > 0) {
      const live = await listToolsCommand(authz, a.id);
      const haveNames = new Set(live.map((t) => t.toolName));
      for (const t of s.tools) {
        if (haveNames.has(t.toolName)) continue;
        await addToolCommand(authz, a.id, {
          toolKind: t.toolKind,
          toolName: t.toolName,
          description: t.description,
          config: { collectionIds: t.collections.map((slug) => ctx.collectionIdBySlug(slug)) },
        });
      }
    }
    return updated;
  },

  delete: async (authz, a) => {
    await deleteMcpServerCommand(authz, a.slug);
  },
};
