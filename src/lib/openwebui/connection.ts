/**
 * Service layer for `openwebui_connection` rows — a stored OpenWebUI instance
 * (base URL + admin API token) the `openwebui-models` MCP integration calls.
 *
 * `createConnection` / `updateConnection` are the *only* places that accept a
 * cleartext token; everywhere else reads the encrypted blob and decrypts at the
 * point of use. `loadConnectionSecret` is the single internal reader that
 * returns the decrypted token, used by the tool builder at call time. The
 * public shapes never carry the ciphertext.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { openwebuiConnection } from "@/lib/db/schema";
import { decryptString, encryptString, preview } from "@/lib/crypto/encryption";
import { createOpenWebUiClient, OpenWebUiApiError } from "@/lib/openwebui/client";
import type { OwuiPairingConfig } from "@/lib/openwebui/pairing-types";

export type OpenWebUiConnectionRow = typeof openwebuiConnection.$inferSelect;

/** Operator-facing shape — ciphertext stripped, never leaves the service. */
export type OpenWebUiConnectionPublic = Omit<OpenWebUiConnectionRow, "adminTokenEncrypted">;

function toPublic(row: OpenWebUiConnectionRow): OpenWebUiConnectionPublic {
  const { adminTokenEncrypted: _drop, ...rest } = row;
  return rest;
}

export type CreateConnectionInput = {
  label: string;
  baseUrl: string;
  adminToken: string;
};

export async function createConnection(
  input: CreateConnectionInput,
): Promise<OpenWebUiConnectionPublic> {
  // Single-tenant per deployment: one OpenWebUI instance, so cap at one
  // connection. The UI hides the add affordance once one exists; this is the
  // service-layer backstop for the MCP create path.
  const [existing] = await db
    .select({ id: openwebuiConnection.id })
    .from(openwebuiConnection)
    .limit(1);
  if (existing) {
    throw new Error("an OpenWebUI connection already exists (one per deployment)");
  }
  const [row] = await db
    .insert(openwebuiConnection)
    .values({
      label: input.label,
      baseUrl: normalizeBaseUrl(input.baseUrl),
      host: normalizeHost(input.baseUrl),
      adminTokenEncrypted: encryptString(input.adminToken),
      adminTokenPreview: preview(input.adminToken),
    })
    .returning();
  if (!row) throw new Error("insert returned no row");
  return toPublic(row);
}

export async function listConnections(): Promise<OpenWebUiConnectionPublic[]> {
  const rows = await db.select().from(openwebuiConnection);
  return rows.map(toPublic);
}

export async function getConnectionPublic(id: string): Promise<OpenWebUiConnectionPublic | null> {
  const [row] = await db
    .select()
    .from(openwebuiConnection)
    .where(eq(openwebuiConnection.id, id))
    .limit(1);
  return row ? toPublic(row) : null;
}

/**
 * Live reachability + admin-token probe for the setup wizard, run before a
 * connection is stored. Builds a client from the cleartext form values and does
 * one admin-gated read (`getToolServers`, the OpenWebUI config surface) so a
 * single call verifies the URL is reachable AND the token is a valid admin key.
 * Never throws — failures map to a typed reason the UI localizes.
 */
export type TestConnectionResult =
  | { ok: true }
  | { ok: false; reason: "unauthorized" | "unreachable" | "error"; detail: string };

export async function testConnection(input: {
  baseUrl: string;
  adminToken: string;
}): Promise<TestConnectionResult> {
  const client = createOpenWebUiClient({ baseUrl: input.baseUrl, token: input.adminToken });
  try {
    await client.getToolServers();
    return { ok: true };
  } catch (err) {
    if (err instanceof OpenWebUiApiError) {
      // 401/403 = the URL answered but the token is missing/non-admin; any other
      // status is a reachable-but-unhappy server (bad path, 5xx, non-JSON).
      const reason = err.status === 401 || err.status === 403 ? "unauthorized" : "error";
      return { ok: false, reason, detail: err.message };
    }
    // fetch threw (DNS, refused, TLS, bad host) → OpenWebUI was not reachable.
    return {
      ok: false,
      reason: "unreachable",
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

export type UpdateConnectionInput = {
  label: string;
  baseUrl: string;
  /** Omit / empty string ⇒ keep the existing stored token (the form never re-shows it). */
  adminToken?: string;
};

export async function updateConnection(
  id: string,
  input: UpdateConnectionInput,
): Promise<OpenWebUiConnectionPublic | null> {
  const patch: Partial<typeof openwebuiConnection.$inferInsert> = {
    label: input.label,
    baseUrl: normalizeBaseUrl(input.baseUrl),
    host: normalizeHost(input.baseUrl),
  };
  const token = input.adminToken?.trim();
  if (token) {
    patch.adminTokenEncrypted = encryptString(token);
    patch.adminTokenPreview = preview(token);
  }
  const [row] = await db
    .update(openwebuiConnection)
    .set(patch)
    .where(eq(openwebuiConnection.id, id))
    .returning();
  return row ? toPublic(row) : null;
}

export async function deleteConnection(id: string): Promise<{ found: boolean }> {
  const deleted = await db
    .delete(openwebuiConnection)
    .where(eq(openwebuiConnection.id, id))
    .returning({ id: openwebuiConnection.id });
  return { found: deleted.length > 0 };
}

/**
 * Internal: load + decrypt the connection's base URL and admin token. Used by
 * the OpenWebUI tool builder at call time. Never exposed via REST.
 */
export async function loadConnectionSecret(
  id: string,
): Promise<{ baseUrl: string; token: string } | null> {
  const [row] = await db
    .select()
    .from(openwebuiConnection)
    .where(eq(openwebuiConnection.id, id))
    .limit(1);
  if (!row) return null;
  return { baseUrl: row.baseUrl, token: decryptString(row.adminTokenEncrypted) };
}

/**
 * Internal: find a stored connection whose `base_url` host matches `rawUrl`'s
 * host and return its decrypted `{ baseUrl, token }`. Used by the file-ingest
 * path to authenticate a pull from OpenWebUI's `/api/v1/files/{id}/content`
 * (the native bridge tool, in pull mode, hands the model that URL). Matching is
 * on host (incl. port) only — exact, never a substring — so the bearer is
 * attached solely when the target is a known, operator-configured OpenWebUI.
 * Returns null for an unparseable URL or no match.
 */
export async function findConnectionSecretForUrl(
  rawUrl: string,
): Promise<{ baseUrl: string; token: string } | null> {
  let targetHost: string;
  try {
    targetHost = new URL(rawUrl).host;
  } catch {
    return null;
  }
  const [row] = await db
    .select()
    .from(openwebuiConnection)
    .where(eq(openwebuiConnection.host, targetHost))
    .limit(1);
  if (!row) return null;
  return { baseUrl: row.baseUrl, token: decryptString(row.adminTokenEncrypted) };
}

/**
 * Internal: record the OpenWebUI-side state created by a successful pairing
 * (the callback key id + `owui_config`). Called by the pairing service after it
 * has provisioned tool servers / bridge in OpenWebUI.
 */
export async function persistPairingState(
  id: string,
  state: { callbackApiKeyId: string; owuiConfig: OwuiPairingConfig },
): Promise<void> {
  await db
    .update(openwebuiConnection)
    .set({ callbackApiKeyId: state.callbackApiKeyId, owuiConfig: state.owuiConfig })
    .where(eq(openwebuiConnection.id, id));
}

/** Internal: clear pairing state on unpair (key revoked + OWUI-side torn down). */
export async function clearPairingState(id: string): Promise<void> {
  await db
    .update(openwebuiConnection)
    .set({ callbackApiKeyId: null, owuiConfig: null })
    .where(eq(openwebuiConnection.id, id));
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
