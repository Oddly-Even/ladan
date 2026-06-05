/**
 * Completion-endpoints adapter. Natural key = slug. The completion model is a
 * `ModelRef`; the attached servers are an ordered slug array (resolved to ids at
 * apply time). The Turnstile secret follows the no-rotate pattern of the
 * provider-credentials adapter: a `SecretRef` is resolved only when its value
 * actually changed (last-4 preview compared against the stored
 * `turnstileSecretPreview`); export emits a PLACEHOLDER env ref, never a value.
 */
import {
  createCompletionEndpointCommand,
  deleteCompletionEndpointCommand,
  listCompletionEndpointsCommand,
  updateCompletionEndpointCommand,
} from "@/lib/commands/completion-endpoints";
import type {
  CompletionEndpointCreate,
  CompletionEndpointUpdate,
} from "@/lib/schemas/completion-endpoint";
import type { CompletionEndpointPublic } from "@/lib/completion-endpoints/store";
import { preview } from "@/lib/crypto/encryption";
import { stableEqual, type ResourceAdapter } from "../resource-adapter";
import type { SpecCompletionEndpoint } from "../spec";

const envVar = (slug: string) =>
  `${slug.toUpperCase().replace(/[^A-Z0-9_]/g, "_")}_TURNSTILE_SECRET`;

export const completionEndpointsAdapter: ResourceAdapter<
  SpecCompletionEndpoint,
  CompletionEndpointPublic
> = {
  type: "completionEndpoints",
  label: "completion endpoint",

  specKey: (s) => s.slug,
  actualKey: (a) => a.slug,

  list: (authz) => listCompletionEndpointsCommand(authz),

  refs: (s) => [
    {
      type: "completionModels" as const,
      key: `${s.completionModel.provider.kind} ${s.completionModel.provider.label} ${s.completionModel.modelName}`,
    },
    ...s.servers.map((slug) => ({ type: "mcpServers" as const, key: slug })),
  ],

  fromDb: (a, ctx) => {
    const completionModel = ctx.completionModelRefById(a.completionModelId);
    if (!completionModel) {
      throw new Error(
        `completion endpoint ${a.slug}: completion model ${a.completionModelId} not resolvable`,
      );
    }
    const servers = a.serverIds
      .map((id) => ctx.mcpServerSlugById(id))
      .filter((slug): slug is string => slug !== undefined);
    if (servers.length === 0) {
      // An endpoint with no resolvable attached server can't be represented
      // (the spec requires ≥1). Throw so export drops it, like other dangling
      // rows — this only arises from a degenerate state (the FK is restrict).
      throw new Error(`completion endpoint ${a.slug}: no attached server resolvable`);
    }
    return {
      slug: a.slug,
      name: a.name,
      description: a.description,
      completionModel,
      servers,
      enabled: a.enabled,
      sessionTtlSeconds: a.sessionTtlSeconds,
      rateLimitPerIp: a.rateLimitPerIp,
      rateLimitWindowSeconds: a.rateLimitWindowSeconds,
      chatMaxPerSession: a.chatMaxPerSession,
      turnstileSitekey: a.turnstileSitekey,
      turnstileExpectedHostname: a.turnstileExpectedHostname,
      ...(a.turnstileSecretPreview
        ? { turnstileSecretRef: { from: "env" as const, var: envVar(a.slug) } }
        : {}),
    };
  },

  diff: (s, a, ctx) => {
    const changed: string[] = [];
    if (s.name !== a.name) changed.push("name");
    if ((s.description ?? a.description) !== a.description) changed.push("description");
    if (ctx.completionModelIdByRef(s.completionModel) !== a.completionModelId) {
      changed.push("completionModel");
    }
    if (
      !stableEqual(
        s.servers.map((slug) => ctx.mcpServerIdBySlug(slug)),
        a.serverIds,
      )
    ) {
      changed.push("servers");
    }
    if ((s.enabled ?? a.enabled) !== a.enabled) changed.push("enabled");
    if ((s.sessionTtlSeconds ?? a.sessionTtlSeconds) !== a.sessionTtlSeconds) {
      changed.push("sessionTtlSeconds");
    }
    if ((s.rateLimitPerIp ?? a.rateLimitPerIp) !== a.rateLimitPerIp) changed.push("rateLimitPerIp");
    if ((s.rateLimitWindowSeconds ?? a.rateLimitWindowSeconds) !== a.rateLimitWindowSeconds) {
      changed.push("rateLimitWindowSeconds");
    }
    if ((s.chatMaxPerSession ?? a.chatMaxPerSession) !== a.chatMaxPerSession) {
      changed.push("chatMaxPerSession");
    }
    if (
      s.turnstileSitekey !== undefined &&
      (s.turnstileSitekey ?? null) !== (a.turnstileSitekey ?? null)
    ) {
      changed.push("turnstileSitekey");
    }
    if (
      s.turnstileExpectedHostname !== undefined &&
      (s.turnstileExpectedHostname ?? null) !== (a.turnstileExpectedHostname ?? null)
    ) {
      changed.push("turnstileExpectedHostname");
    }
    if (s.turnstileSecretRef === null) {
      if (a.turnstileSecretPreview !== null) changed.push("turnstileSecret");
    } else if (s.turnstileSecretRef) {
      let resolvedPreview: string | undefined;
      try {
        resolvedPreview = preview(ctx.resolveSecret(s.turnstileSecretRef));
      } catch {
        resolvedPreview = undefined;
      }
      if (resolvedPreview !== undefined && resolvedPreview !== a.turnstileSecretPreview) {
        changed.push("turnstileSecret");
      }
    }
    return changed;
  },

  create: (authz, s, ctx) => {
    const input: CompletionEndpointCreate = {
      slug: s.slug,
      name: s.name,
      ...(s.description !== undefined ? { description: s.description } : {}),
      completionModelId: ctx.completionModelIdByRef(s.completionModel),
      serverIds: s.servers.map((slug) => ctx.mcpServerIdBySlug(slug)),
      ...(s.enabled !== undefined ? { enabled: s.enabled } : {}),
      ...(s.sessionTtlSeconds !== undefined ? { sessionTtlSeconds: s.sessionTtlSeconds } : {}),
      ...(s.rateLimitPerIp !== undefined ? { rateLimitPerIp: s.rateLimitPerIp } : {}),
      ...(s.rateLimitWindowSeconds !== undefined
        ? { rateLimitWindowSeconds: s.rateLimitWindowSeconds }
        : {}),
      ...(s.chatMaxPerSession !== undefined ? { chatMaxPerSession: s.chatMaxPerSession } : {}),
      ...(s.turnstileSitekey !== undefined ? { turnstileSitekey: s.turnstileSitekey } : {}),
      ...(s.turnstileExpectedHostname !== undefined
        ? { turnstileExpectedHostname: s.turnstileExpectedHostname }
        : {}),
      ...(s.turnstileSecretRef ? { turnstileSecret: ctx.resolveSecret(s.turnstileSecretRef) } : {}),
    };
    return createCompletionEndpointCommand(authz, input);
  },

  update: (authz, s, a, ctx) => {
    const patch: CompletionEndpointUpdate = {
      name: s.name,
      completionModelId: ctx.completionModelIdByRef(s.completionModel),
      serverIds: s.servers.map((slug) => ctx.mcpServerIdBySlug(slug)),
      ...(s.description !== undefined ? { description: s.description } : {}),
      ...(s.enabled !== undefined ? { enabled: s.enabled } : {}),
      ...(s.sessionTtlSeconds !== undefined ? { sessionTtlSeconds: s.sessionTtlSeconds } : {}),
      ...(s.rateLimitPerIp !== undefined ? { rateLimitPerIp: s.rateLimitPerIp } : {}),
      ...(s.rateLimitWindowSeconds !== undefined
        ? { rateLimitWindowSeconds: s.rateLimitWindowSeconds }
        : {}),
      ...(s.chatMaxPerSession !== undefined ? { chatMaxPerSession: s.chatMaxPerSession } : {}),
      ...(s.turnstileSitekey !== undefined ? { turnstileSitekey: s.turnstileSitekey } : {}),
      ...(s.turnstileExpectedHostname !== undefined
        ? { turnstileExpectedHostname: s.turnstileExpectedHostname }
        : {}),
    };
    // Turnstile secret: null clears; a ref is resolved only when its value
    // actually changed (no-rotate); undefined leaves it untouched.
    if (s.turnstileSecretRef === null) patch.turnstileSecret = null;
    else if (s.turnstileSecretRef) {
      let resolved: string | undefined;
      try {
        resolved = ctx.resolveSecret(s.turnstileSecretRef);
      } catch {
        resolved = undefined;
      }
      if (resolved !== undefined && preview(resolved) !== a.turnstileSecretPreview) {
        patch.turnstileSecret = resolved;
      }
    }
    return updateCompletionEndpointCommand(authz, a.slug, patch);
  },

  delete: async (authz, a) => {
    await deleteCompletionEndpointCommand(authz, a.slug);
  },

  isExternallyManaged: () => false,
};
