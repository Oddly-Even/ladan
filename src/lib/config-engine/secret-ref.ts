/**
 * Secret references for the declarative config engine. A spec NEVER contains a
 * plaintext or ciphertext secret — it carries a `SecretRef` that the engine
 * resolves to a value only at apply time (and only when a create actually needs
 * it). Export emits a ref placeholder, never a value, so an exported spec is safe
 * to commit and re-apply without leaking or rotating secrets.
 *
 * Source: src/lib/config-engine/spec.ts (where refs are embedded per resource).
 */
import { z } from "@/lib/openapi/zod";
import { readFileSync } from "node:fs";

export const SecretRefSchema = z.discriminatedUnion("from", [
  z.object({ from: z.literal("env"), var: z.string().min(1) }),
  z.object({ from: z.literal("file"), path: z.string().min(1) }),
  // `literal` is for CLI/throwaway use only — discouraged in committed specs.
  z.object({ from: z.literal("literal"), value: z.string().min(1) }),
]);

export type SecretRef = z.infer<typeof SecretRefSchema>;

/** Resolve a ref to its plaintext value. Called at apply time, never at import. */
export function resolveSecretRef(ref: SecretRef): string {
  switch (ref.from) {
    case "env": {
      const v = process.env[ref.var];
      if (v === undefined || v === "") {
        throw new Error(`secret env var ${ref.var} is not set`);
      }
      return v;
    }
    case "file": {
      try {
        return readFileSync(ref.path, "utf8").trim();
      } catch (e) {
        throw new Error(
          `cannot read secret file ${ref.path}: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
    case "literal":
      return ref.value;
  }
}
