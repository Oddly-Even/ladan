/**
 * Service layer for `eneo_connection` rows — a stored Eneo instance (base URL +
 * service API key) the Eneo integration calls to register Ladan's MCP servers.
 *
 * Mirrors `src/lib/openwebui/connection.ts`: `createConnection` /
 * `updateConnection` are the *only* places that accept a cleartext service key;
 * everywhere else reads the encrypted blob and decrypts at the point of use
 * (`loadConnectionSecret`). The public shapes never carry the ciphertext.
 *
 * The stored key is a tenant-scoped, admin, **user-owned** Eneo key (`X-API-Key`)
 * the operator mints in Eneo's own UI and pastes here. It must be user-owned (not
 * a service key): Eneo's `require_user_for_creation` rejects service keys on every
 * resource-create call, and registering an MCP server is a create, so a service
 * key fails on the first pairing/provisioning. Eneo blocks API-key creation over
 * its API, so Ladan cannot self-provision it. See `docs/eneo.md` ▸ "Eneo API key
 * permission levels". (The `serviceKey*` field names are historical.)
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { eneoConnection } from "@/lib/db/schema";
import { decryptString, encryptString, preview } from "@/lib/crypto/encryption";
import type { EneoPairingConfig } from "@/lib/eneo/pairing-types";

export type EneoConnectionRow = typeof eneoConnection.$inferSelect;

/** Operator-facing shape — ciphertext stripped, never leaves the service. */
export type EneoConnectionPublic = Omit<EneoConnectionRow, "serviceKeyEncrypted">;

function toPublic(row: EneoConnectionRow): EneoConnectionPublic {
  const { serviceKeyEncrypted: _drop, ...rest } = row;
  return rest;
}

export type CreateConnectionInput = {
  label: string;
  baseUrl: string;
  serviceKey: string;
};

export async function createConnection(
  input: CreateConnectionInput,
): Promise<EneoConnectionPublic> {
  const [row] = await db
    .insert(eneoConnection)
    .values({
      label: input.label,
      baseUrl: normalizeBaseUrl(input.baseUrl),
      host: normalizeHost(input.baseUrl),
      serviceKeyEncrypted: encryptString(input.serviceKey),
      serviceKeyPreview: preview(input.serviceKey),
    })
    .returning();
  if (!row) throw new Error("insert returned no row");
  return toPublic(row);
}

export async function listConnections(): Promise<EneoConnectionPublic[]> {
  const rows = await db.select().from(eneoConnection);
  return rows.map(toPublic);
}

export async function getConnectionPublic(id: string): Promise<EneoConnectionPublic | null> {
  const [row] = await db.select().from(eneoConnection).where(eq(eneoConnection.id, id)).limit(1);
  return row ? toPublic(row) : null;
}

export type UpdateConnectionInput = {
  label: string;
  baseUrl: string;
  /** Omit / empty string ⇒ keep the existing stored key (the form never re-shows it). */
  serviceKey?: string;
};

export async function updateConnection(
  id: string,
  input: UpdateConnectionInput,
): Promise<EneoConnectionPublic | null> {
  const patch: Partial<typeof eneoConnection.$inferInsert> = {
    label: input.label,
    baseUrl: normalizeBaseUrl(input.baseUrl),
    host: normalizeHost(input.baseUrl),
  };
  const key = input.serviceKey?.trim();
  if (key) {
    patch.serviceKeyEncrypted = encryptString(key);
    patch.serviceKeyPreview = preview(key);
  }
  const [row] = await db
    .update(eneoConnection)
    .set(patch)
    .where(eq(eneoConnection.id, id))
    .returning();
  return row ? toPublic(row) : null;
}

export async function deleteConnection(id: string): Promise<{ found: boolean }> {
  const deleted = await db
    .delete(eneoConnection)
    .where(eq(eneoConnection.id, id))
    .returning({ id: eneoConnection.id });
  return { found: deleted.length > 0 };
}

/**
 * Internal: load + decrypt the connection's base URL and service key. Used by
 * the pairing service to build an Eneo client. Never exposed via REST.
 */
export async function loadConnectionSecret(
  id: string,
): Promise<{ baseUrl: string; apiKey: string } | null> {
  const [row] = await db.select().from(eneoConnection).where(eq(eneoConnection.id, id)).limit(1);
  if (!row) return null;
  return { baseUrl: row.baseUrl, apiKey: decryptString(row.serviceKeyEncrypted) };
}

/**
 * Internal: record the Eneo-side state created by a successful pairing (the
 * callback key id + `eneo_config`). Called by the pairing service after it has
 * registered + enabled + approved the MCP servers in Eneo.
 */
export async function persistPairingState(
  id: string,
  state: { callbackApiKeyId: string; eneoConfig: EneoPairingConfig },
): Promise<void> {
  await db
    .update(eneoConnection)
    .set({ callbackApiKeyId: state.callbackApiKeyId, eneoConfig: state.eneoConfig })
    .where(eq(eneoConnection.id, id));
}

/** Internal: clear pairing state on unpair (key revoked + Eneo-side torn down). */
export async function clearPairingState(id: string): Promise<void> {
  await db
    .update(eneoConnection)
    .set({ callbackApiKeyId: null, eneoConfig: null })
    .where(eq(eneoConnection.id, id));
}

/** Trim a trailing slash so route concatenation (`${base}/api/v1/...`) is clean. */
function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

/**
 * Parse the host (incl. port) from a base URL for the unique `host` column.
 * Throws on an unparseable URL — create/update validate the URL upstream, so a
 * bad value here is a programming error, not operator input.
 */
function normalizeHost(raw: string): string {
  return new URL(raw.trim()).host;
}
