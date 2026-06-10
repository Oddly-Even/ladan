/**
 * Provider-credentials adapter. Natural key = `${kind} ${label}` (so a label
 * change pairs as delete + create). `baseUrl` updates in place, and the API key
 * rotates when `apiKeyRef` resolves to a different key. The ref source is not
 * persisted, so `diff` detects a changed key by comparing the resolved secret's
 * preview (last-4) against the stored `apiKeyPreview` — a rotation to a key with
 * the same last-4 is therefore not detected. Export emits a PLACEHOLDER env ref
 * (never the value/ciphertext/preview).
 */
import {
  createProviderCredentialCommand,
  deleteProviderCredentialCommand,
  listProviderCredentialsCommand,
  updateProviderCredentialCommand,
} from "@/lib/commands/providers";
import { preview } from "@/lib/crypto/encryption";
import type { ProviderCredentialPublic } from "@/lib/providers/credentials";
import type { ResolveCtx, ResourceAdapter } from "../resource-adapter";
import type { SpecProviderCredential } from "../spec";

/**
 * The resolved key when `apiKeyRef` points at a different key than the stored
 * one; undefined for same key, unset ref, or a ref that can't be resolved at
 * plan time (e.g. env var unset — nothing to compare against).
 */
function rotatedKey(
  s: SpecProviderCredential,
  a: ProviderCredentialPublic,
  ctx: ResolveCtx,
): string | undefined {
  if (!s.apiKeyRef) return undefined;
  let resolved: string;
  try {
    resolved = ctx.resolveSecret(s.apiKeyRef);
  } catch {
    return undefined;
  }
  return preview(resolved) !== a.apiKeyPreview ? resolved : undefined;
}

export const providerCredentialsAdapter: ResourceAdapter<
  SpecProviderCredential,
  ProviderCredentialPublic
> = {
  type: "providerCredentials",
  label: "provider credential",

  specKey: (s) => `${s.kind} ${s.label}`,
  actualKey: (a) => `${a.kind} ${a.label}`,

  list: (authz) => listProviderCredentialsCommand(authz),

  fromDb: (a) => ({
    kind: a.kind,
    label: a.label,
    baseUrl: a.baseUrl ?? null,
    apiKeyRef: { from: "env", var: `${a.label.toUpperCase().replace(/[^A-Z0-9_]/g, "_")}_API_KEY` },
  }),

  diff: (s, a, ctx) => {
    const changes: string[] = [];
    if ((s.baseUrl ?? null) !== (a.baseUrl ?? null)) changes.push("baseUrl");
    if (rotatedKey(s, a, ctx) !== undefined) changes.push("apiKey");
    return changes;
  },

  create: (authz, s, ctx) => {
    if (!s.apiKeyRef) {
      throw new Error(`provider credential ${s.kind}/${s.label}: apiKeyRef required to create`);
    }
    return createProviderCredentialCommand(authz, {
      kind: s.kind,
      label: s.label,
      baseUrl: s.baseUrl ?? null,
      apiKey: ctx.resolveSecret(s.apiKeyRef),
    });
  },

  update: async (authz, s, a, ctx) => {
    const patch: { baseUrl?: string | null; apiKey?: string } = {};
    if ((s.baseUrl ?? null) !== (a.baseUrl ?? null)) patch.baseUrl = s.baseUrl ?? null;
    const apiKey = rotatedKey(s, a, ctx);
    if (apiKey !== undefined) patch.apiKey = apiKey;
    return updateProviderCredentialCommand(authz, a.id, patch);
  },

  delete: async (authz, a) => {
    await deleteProviderCredentialCommand(authz, a.id);
  },

  isExternallyManaged: () => false,
};
