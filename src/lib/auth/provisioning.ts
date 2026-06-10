/**
 * Auth gate for the collection-provisioning REST routes — the surface an
 * external knowledge provider (e.g. Eneo) drives to create a collection and get
 * back a live, per-collection MCP endpoint (`POST /api/collections`,
 * `GET /api/collections/{slug}/mcp`).
 *
 * Unlike the operator REST gate (`requireCanApi`, a session cookie) these routes
 * are machine-to-machine: the caller presents a static `Authorization: Bearer`
 * that resolves to an `api_key` row with the `provisioning` authority set
 * (minted + shown once from Ladan ▸ Integrations ▸ Eneo). A provisioning key
 * carries no MCP-server access, so it can ONLY provision — it can't call
 * `/mcp/{slug}`.
 *
 * Returns the same `{ value, denied }` discriminator the route handlers use:
 * `if (denied) return denied;`.
 */
import { NextResponse } from "next/server";
import { resolveApiKey } from "@/lib/auth/api-keys";

const BEARER_PREFIX = "Bearer ";

export type ProvisioningAuth =
  | { apiKeyId: string; denied: null }
  | { apiKeyId: null; denied: NextResponse };

/**
 * Resolve the inbound provisioning bearer. 401 when the header is missing or the
 * token doesn't resolve / is revoked; 403 when a valid key lacks the
 * `provisioning` authority (a meaningful, actionable distinction for the caller).
 */
export async function resolveProvisioningBearer(request: Request): Promise<ProvisioningAuth> {
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith(BEARER_PREFIX)) {
    return {
      apiKeyId: null,
      denied: NextResponse.json({ error: "missing Authorization: Bearer header" }, { status: 401 }),
    };
  }
  const token = header.slice(BEARER_PREFIX.length).trim();
  const resolved = await resolveApiKey(token);
  if (!resolved) {
    return {
      apiKeyId: null,
      denied: NextResponse.json({ error: "bearer not recognised or revoked" }, { status: 401 }),
    };
  }
  if (!resolved.surfaces.includes("provisioning")) {
    return {
      apiKeyId: null,
      denied: NextResponse.json(
        { error: "this grant's bearer is not valid on the provisioning surface" },
        { status: 403 },
      ),
    };
  }
  return { apiKeyId: resolved.apiKeyId, denied: null };
}
