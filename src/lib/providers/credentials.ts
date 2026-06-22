/**
 * Service layer for provider_credential rows.
 *
 * `createProviderCredential` and `updateProviderCredential` are the *only*
 * places that accept a cleartext API key — the rest of the codebase always
 * reads the encrypted blob and only decrypts at the point of use (see
 * ai-sdk-factory).
 */
import { asc, count, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  completionModel,
  embeddingModel,
  providerCredential,
  rerankModel,
  transcriptionModel,
} from "@/lib/db/schema";
import { encryptString, preview } from "@/lib/crypto/encryption";
import { defaultLocalityForCredentialKind, type DataLocality } from "@/lib/confidentiality/levels";
import type { ProviderCredentialRow, ProviderKind } from "./types";

export type ProviderCredentialPublic = Omit<ProviderCredentialRow, "apiKeyEncrypted">;

export type CreateProviderCredentialInput = {
  kind: ProviderKind;
  label: string;
  baseUrl?: string | null;
  apiKey: string;
  /** Data-locality / trust. Defaults from `kind` (always `external`) when omitted. */
  dataLocality?: DataLocality;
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
      dataLocality: input.dataLocality ?? defaultLocalityForCredentialKind(input.kind),
      apiKeyEncrypted,
      apiKeyPreview,
    })
    .returning();

  if (!row) throw new Error("insert returned no row");
  return toPublic(row);
}

export type UpdateProviderCredentialInput = {
  label?: string;
  /** `null` clears the base URL (rejected for openai-compatible credentials). */
  baseUrl?: string | null;
  /** Cleartext replacement key (rotation) — re-encrypted, preview recomputed. */
  apiKey?: string;
  /** Operator-confirmed data-locality / trust for this credential's models. */
  dataLocality?: DataLocality;
};

export async function updateProviderCredential(
  id: string,
  input: UpdateProviderCredentialInput,
): Promise<ProviderCredentialPublic | null> {
  const existing = await loadProviderCredential(id);
  if (!existing) return null;
  if (existing.kind === "openai-compatible" && input.baseUrl === null) {
    throw new Error("openai-compatible credentials require a baseUrl");
  }
  const set: Partial<typeof providerCredential.$inferInsert> = {};
  if (input.label !== undefined) set.label = input.label;
  if (input.baseUrl !== undefined) set.baseUrl = input.baseUrl;
  if (input.dataLocality !== undefined) set.dataLocality = input.dataLocality;
  if (input.apiKey !== undefined) {
    set.apiKeyEncrypted = encryptString(input.apiKey);
    set.apiKeyPreview = preview(input.apiKey);
  }
  if (Object.keys(set).length === 0) return toPublic(existing);

  const [row] = await db
    .update(providerCredential)
    .set(set)
    .where(eq(providerCredential.id, id))
    .returning();
  return row ? toPublic(row) : null;
}

export async function listProviderCredentials(): Promise<ProviderCredentialPublic[]> {
  const rows = await db.select().from(providerCredential).orderBy(asc(providerCredential.label));
  return rows.map(toPublic);
}

/**
 * Counts of model rows that reference this provider credential. A credential
 * is deletable only when both counts are zero — the FK from
 * `embedding_model` / `completion_model` to `provider_credential` has no
 * cascade, so a bare DELETE would 23503 from Postgres anyway; this gate
 * surfaces a friendly error before the SQL runs.
 */
export type ProviderCredentialUsage = {
  embeddingModelCount: number;
  completionModelCount: number;
  rerankModelCount: number;
  transcriptionModelCount: number;
};

export async function getProviderCredentialUsage(id: string): Promise<ProviderCredentialUsage> {
  const [embeddings, completions, reranks, transcriptions] = await Promise.all([
    db
      .select({ n: count() })
      .from(embeddingModel)
      .where(eq(embeddingModel.providerCredentialId, id))
      .then((r) => r[0]?.n ?? 0),
    db
      .select({ n: count() })
      .from(completionModel)
      .where(eq(completionModel.providerCredentialId, id))
      .then((r) => r[0]?.n ?? 0),
    db
      .select({ n: count() })
      .from(rerankModel)
      .where(eq(rerankModel.providerCredentialId, id))
      .then((r) => r[0]?.n ?? 0),
    db
      .select({ n: count() })
      .from(transcriptionModel)
      .where(eq(transcriptionModel.providerCredentialId, id))
      .then((r) => r[0]?.n ?? 0),
  ]);
  return {
    embeddingModelCount: embeddings,
    completionModelCount: completions,
    rerankModelCount: reranks,
    transcriptionModelCount: transcriptions,
  };
}

export type DeleteProviderCredentialResult =
  | { deleted: true }
  | { deleted: false; reason: "not_found" }
  | { deleted: false; reason: "in_use"; usage: ProviderCredentialUsage };

export async function deleteProviderCredential(
  id: string,
): Promise<DeleteProviderCredentialResult> {
  const usage = await getProviderCredentialUsage(id);
  if (
    usage.embeddingModelCount > 0 ||
    usage.completionModelCount > 0 ||
    usage.rerankModelCount > 0 ||
    usage.transcriptionModelCount > 0
  ) {
    return { deleted: false, reason: "in_use", usage };
  }
  const deleted = await db
    .delete(providerCredential)
    .where(eq(providerCredential.id, id))
    .returning({ id: providerCredential.id });
  if (deleted.length === 0) return { deleted: false, reason: "not_found" };
  return { deleted: true };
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
