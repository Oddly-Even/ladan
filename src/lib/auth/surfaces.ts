/**
 * Grant surfaces — WHERE a grant's bearer is valid. One small set instead of
 * the old `provisioning` / `apiAccess` booleans + implicit MCP access:
 *
 *   - `mcp`          — the grant's tool surface: `/mcp/{slug}` (Streamable HTTP)
 *                      and its REST/OpenAPI projection (`/mcp/{slug}/openapi.json`,
 *                      `/mcp/{slug}/tools/{name}`).
 *   - `rest`         — the REST data plane: upload staging (`/api/uploads`) and
 *                      push data sources (`/api/sources/{id}/documents*`).
 *   - `chat`         — internal: the grant a completion endpoint owns. Its
 *                      bearer is minted and discarded — every wire gate rejects
 *                      it; only the endpoint's chat runtime consumes the scope.
 *
 * Pure constants — safe to import from the schema, client components, and the
 * auth layer alike.
 */
export const API_KEY_SURFACES = ["mcp", "rest", "chat"] as const;
export type ApiKeySurface = (typeof API_KEY_SURFACES)[number];

/** The surfaces an operator can put on an ordinary grant (never `chat`). */
export const OPERATOR_GRANT_SURFACES = ["mcp", "rest"] as const;

const SURFACE_SET: ReadonlySet<string> = new Set(API_KEY_SURFACES);

export function isApiKeySurface(value: string): value is ApiKeySurface {
  return SURFACE_SET.has(value);
}

/**
 * Throw unless the set is a valid grant-surface combination: non-empty, and
 * `chat` strictly alone (an internal credential must not double as anything
 * else).
 */
export function assertValidSurfaces(surfaces: readonly ApiKeySurface[]): void {
  if (surfaces.length === 0) {
    throw new Error("a grant needs at least one surface");
  }
  if (surfaces.includes("chat") && surfaces.length > 1) {
    throw new Error("a chat grant is exclusive — it cannot carry other surfaces");
  }
}
