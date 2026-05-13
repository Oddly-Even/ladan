/**
 * Service layer for provider_credential rows.
 *
 * `createProviderCredential` is the *only* place that accepts a cleartext API
 * key — the rest of the codebase always reads the encrypted blob and only
 * decrypts at the point of use (see ai-sdk-factory).
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { providerCredential } from "@/lib/db/schema";
import { encryptString, preview } from "@/lib/crypto/encryption";
import type { ProviderCredentialRow, ProviderKind } from "./types";

export type ProviderCredentialPublic = Omit<ProviderCredentialRow, "apiKeyEncrypted">;

export type CreateProviderCredentialInput = {
  kind: ProviderKind;
  label: string;
  baseUrl?: string | null;
  apiKey: string;
};

function toPublic(row: ProviderCredentialRow): ProviderCredentialPublic {
  // Strip the ciphertext so it never leaves the service layer.
  const { apiKeyEncrypted: _drop, ...rest } = row;
  return rest;
}

export async function createProviderCredential(
  input: CreateProviderCredentialInput,
): Promise<ProviderCredentialPublic> {
  if (input.kind === "openai-compatible" && !input.baseUrl) {
    throw new Error("openai-compatible credentials require a baseUrl");
  }
  const apiKeyEncrypted = encryptString(input.apiKey);
  const apiKeyPreview = preview(input.apiKey);

  const [row] = await db
    .insert(providerCredential)
    .values({
      kind: input.kind,
      label: input.label,
      baseUrl: input.baseUrl ?? null,
      apiKeyEncrypted,
      apiKeyPreview,
    })
    .returning();

  if (!row) throw new Error("insert returned no row");
  return toPublic(row);
}

export async function listProviderCredentials(): Promise<ProviderCredentialPublic[]> {
  const rows = await db.select().from(providerCredential);
  return rows.map(toPublic);
}

export async function deleteProviderCredential(id: string): Promise<boolean> {
  const deleted = await db
    .delete(providerCredential)
    .where(eq(providerCredential.id, id))
    .returning({ id: providerCredential.id });
  return deleted.length > 0;
}

/**
 * Internal: load the full row (with ciphertext) by id. Used by ai-sdk-factory
 * at embed time. Not exposed via REST.
 */
export async function loadProviderCredential(id: string): Promise<ProviderCredentialRow | null> {
  const [row] = await db
    .select()
    .from(providerCredential)
    .where(eq(providerCredential.id, id))
    .limit(1);
  return row ?? null;
}
