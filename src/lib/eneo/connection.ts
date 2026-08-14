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
import { createEneoClient } from "@/lib/eneo/client";
import { probeConnection, type ConnectionProbe } from "@/lib/integrations/connection-probe";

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
  // Single-tenant per deployment: one Eneo instance, so cap at one connection.
  // The UI hides the add affordance once one exists; this is the service-layer
  // backstop for the MCP create path.
  const [existing] = await db.select({ id: eneoConnection.id }).from(eneoConnection).limit(1);
  if (existing) {
    throw new Error("an Eneo connection already exists (one per deployment)");
  }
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

/**
 * Live reachability + admin-key probe. One authenticated read of `/spaces/` —
 * the same call the destination picker makes — so a single round-trip proves
 * the URL answers, the key is accepted, and the key can actually see the spaces
 * a service would publish into. Never throws; failures come back classified.
 *
 * Used two ways: with cleartext form values, to validate before a connection is
 * stored (`testConnection`), and against a stored row, to report the health of
 * a connection that already exists (`testStoredConnection`).
 */
export function testConnection(input: {
  baseUrl: string;
  serviceKey: string;
}): Promise<ConnectionProbe> {
  const client = createEneoClient({ baseUrl: input.baseUrl, apiKey: input.serviceKey });
  return probeConnection(async () => ({ destinations: (await client.listSpaces()).length }));
}

/** `testConnection` for an already-stored connection. Null when the row is gone. */
export async function testStoredConnection(id: string): Promise<ConnectionProbe | null> {
  const secret = await loadConnectionSecret(id);
  if (!secret) return null;
  return testConnection({ baseUrl: secret.baseUrl, serviceKey: secret.apiKey });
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
 * the provisioning service to build an Eneo client. Never exposed via REST.
 */
export async function loadConnectionSecret(
  id: string,
): Promise<{ baseUrl: string; apiKey: string } | null> {
  const [row] = await db.select().from(eneoConnection).where(eq(eneoConnection.id, id)).limit(1);
  if (!row) return null;
  return { baseUrl: row.baseUrl, apiKey: decryptString(row.serviceKeyEncrypted) };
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
