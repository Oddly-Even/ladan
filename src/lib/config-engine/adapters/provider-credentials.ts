/**
 * Provider-credentials adapter. Natural key = `${kind} ${label}`. The API key is
 * resolved from `apiKeyRef` only on create and never rotated — there is no update
 * service for this table (create/list/delete/load only), so `baseUrl` is
 * immutable: a change is a plan error directing to delete-and-recreate. Export
 * emits a PLACEHOLDER env ref (never the value/ciphertext/preview).
 */
import {
  createProviderCredentialCommand,
  deleteProviderCredentialCommand,
  listProviderCredentialsCommand,
} from "@/lib/commands/providers";
import type { ProviderCredentialPublic } from "@/lib/providers/credentials";
import type { ResourceAdapter } from "../resource-adapter";
import type { SpecProviderCredential } from "../spec";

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

  diff: (s, a) => {
    if ((s.baseUrl ?? null) !== (a.baseUrl ?? null)) {
      throw new Error(
        `provider credential ${a.kind} ${a.label}: baseUrl is immutable (no update path) — delete and recreate`,
      );
    }
    return [];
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

  update: () => {
    throw new Error("provider credentials cannot be updated");
  },

  delete: async (authz, a) => {
    await deleteProviderCredentialCommand(authz, a.id);
  },

  isExternallyManaged: () => false,
};
