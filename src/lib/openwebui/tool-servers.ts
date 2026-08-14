/**
 * Shared OpenWebUI tool-server reconcile helpers.
 *
 * Registering a Ladan MCP surface as an OpenWebUI OpenAPI tool server (an entry
 * in the `TOOL_SERVER_CONNECTIONS` admin config) is the same mechanic for two
 * flows:
 *   - connection-wide pairing (`pairing.ts`) — configured `/mcp/{slug}`
 *     endpoints sharing ONE callback key, and
 *   - per-grant provisioning (`provision-grant.ts`) — ONE entry per grant, at
 *     its channel's runtime endpoint, carrying that grant's own bearer.
 *
 * The merge is keyed by URL: Ladan entries are replaced in place (preserving any
 * fields OpenWebUI added), foreign entries are left untouched, new ones appended.
 * Because foreign/other-Ladan entries are matched by URL first, two grants
 * carrying different keys for different endpoint URLs coexist without clobbering
 * each other — only an entry at the *same* URL is rewritten.
 */
import type { OpenWebUiClient, OpenWebUiToolServer } from "./client";

/** OpenWebUI fetches `${url}/${path}` for the spec — Ladan serves it here. */
export const TOOL_SERVER_PATH = "openapi.json";

/**
 * One desired Ladan tool-server entry: the public URL OpenWebUI fetches the spec
 * from, plus the display name/description it shows. The URL is passed in rather
 * than derived from a slug — a grant's tool server is now its channel's runtime
 * endpoint (`/mcp/runtime/{channelRef}`), while connection-wide pairing still
 * registers configured `/mcp/{slug}` endpoints.
 */
export type ToolServerSpec = { url: string; name: string; description: string };

export type StructuralEntry = {
  url: string;
  path: string;
  type: string;
  auth_type: string;
  config: Record<string, unknown>;
  info: Record<string, unknown>;
};

/** The non-secret fields of a Ladan tool-server entry. */
export function structuralEntry(server: ToolServerSpec, url: string = server.url): StructuralEntry {
  return {
    url,
    path: TOOL_SERVER_PATH,
    type: "openapi",
    auth_type: "bearer",
    config: { enable: true, access_control: null },
    info: { name: server.name, description: server.description },
  };
}

/**
 * Merge the desired Ladan tool-server entries into OpenWebUI's existing list,
 * matched by URL: replace ours in place (preserving unknown fields OpenWebUI
 * added), leave foreign entries untouched, append any new ones. No duplicates.
 *
 * `cleartext` is the freshly-minted/rotated key, or undefined when reconciling
 * structure only. When undefined the secret is taken from the matched entry,
 * falling back to any other desired-URL entry — so a structure-only reconcile
 * (pairing's reuse path) keeps the installed secret. Provisioning always passes
 * a cleartext (it rotates the grant each time), so its per-grant keys are written
 * verbatim and never inherited from a sibling.
 */
export function reconcileToolServers(
  existing: OpenWebUiToolServer[],
  desired: ToolServerSpec[],
  cleartext: string | undefined,
): OpenWebUiToolServer[] {
  const wanted = new Map<string, ToolServerSpec>();
  for (const s of desired) wanted.set(s.url, s);

  const inheritedKey = existing.find(
    (e) => wanted.has(e.url) && typeof e.key === "string" && e.key.length > 0,
  )?.key as string | undefined;
  const keyFor = (existingKey: string | null) => cleartext ?? existingKey ?? inheritedKey ?? null;

  const merged: OpenWebUiToolServer[] = [];
  const seen = new Set<string>();
  for (const e of existing) {
    const server = wanted.get(e.url);
    if (!server) {
      merged.push(e);
      continue;
    }
    merged.push({
      ...e,
      ...structuralEntry(server, e.url),
      key: keyFor(typeof e.key === "string" ? e.key : null),
    });
    seen.add(e.url);
  }
  for (const [url, server] of wanted) {
    if (seen.has(url)) continue;
    merged.push({ ...structuralEntry(server, url), key: keyFor(null) });
  }
  return merged;
}

/**
 * Ask OpenWebUI to verify each registered Ladan tool server. Returns the URLs
 * OpenWebUI could NOT reach (a localhost/unreachable PUBLIC_BASE_URL is the usual
 * cause). Indeterminate results (older OpenWebUI without the verify endpoint, or
 * a transient error) are treated as reachable so we don't cry wolf. Best-effort.
 */
export async function verifyExposedToolServers(
  client: OpenWebUiClient,
  merged: OpenWebUiToolServer[],
  desired: ToolServerSpec[],
): Promise<string[]> {
  const desiredUrls = new Set(desired.map((s) => s.url));
  const entries = merged.filter((e) => desiredUrls.has(e.url));
  try {
    const results = await Promise.all(
      entries.map(async (e) => ({ url: e.url, ok: await client.verifyToolServer(e) })),
    );
    return results.filter((r) => r.ok === false).map((r) => r.url);
  } catch {
    return [];
  }
}
