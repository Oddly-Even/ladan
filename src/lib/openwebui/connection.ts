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
  const [row] = await db
    .insert(openwebuiConnection)
    .values({
      label: input.label,
      baseUrl: normalizeBaseUrl(input.baseUrl),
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
  const rows = await db.select().from(openwebuiConnection);
  const match = rows.find((row) => hostOf(row.baseUrl) === targetHost);
  if (!match) return null;
  return { baseUrl: match.baseUrl, token: decryptString(match.adminTokenEncrypted) };
}

function hostOf(raw: string): string | null {
  try {
    return new URL(raw).host;
  } catch {
    return null;
  }
}

/** Trim a trailing slash so route concatenation (`${base}/api/v1/...`) is clean. */
function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}
