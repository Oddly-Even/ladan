import type { LadanConfigSpec } from "./spec";
import type { SecretRef } from "./secret-ref";
import { expandSpec } from "./modules";

function envName(value: string, suffix: string): string {
  return `${value.toUpperCase().replace(/[^A-Z0-9_]/g, "_")}_${suffix}`;
}

function sanitizeRef(ref: SecretRef | undefined, placeholder: string): SecretRef | undefined {
  if (!ref) return undefined;
  return ref.from === "literal" ? { from: "env", var: placeholder } : ref;
}

/**
 * Active config documents must be safe to export directly. Operators may use
 * literal refs as apply/promote inputs, but only placeholder refs are persisted.
 */
export function sanitizeSpecForActive(spec: LadanConfigSpec): LadanConfigSpec {
  const expanded = expandSpec(spec);
  return {
    ...expanded,
    providerCredentials: expanded.providerCredentials.map((entry) => ({
      ...entry,
      apiKeyRef: sanitizeRef(entry.apiKeyRef, envName(entry.label, "API_KEY")),
    })),
    crawlSources: expanded.crawlSources.map((entry) => ({
      ...entry,
      httpAuth: entry.httpAuth
        ? {
            ...entry.httpAuth,
            passwordRef: sanitizeRef(
              entry.httpAuth.passwordRef,
              envName(entry.url, "HTTP_PASSWORD"),
            )!,
          }
        : entry.httpAuth,
    })),
    completionEndpoints: expanded.completionEndpoints.map((entry) => ({
      ...entry,
      turnstileSecretRef:
        entry.turnstileSecretRef === null
          ? null
          : sanitizeRef(entry.turnstileSecretRef, envName(entry.slug, "TURNSTILE_SECRET")),
    })),
    apiKeys: expanded.apiKeys.map((entry) => ({
      ...entry,
      tokenRef: sanitizeRef(entry.tokenRef, envName(entry.name, "API_KEY")),
    })),
  };
}
