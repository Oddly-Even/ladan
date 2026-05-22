/**
 * Tri-state resolution for per-server `required_scopes` against the
 * deployment-wide `OAUTH_DEFAULT_SCOPES`. The contract:
 *
 *   - `required_scopes` IS NULL   → inherit `defaultScopes`
 *   - `required_scopes` IS `[]`   → explicit "no scope check" override
 *   - `required_scopes` IS [...]  → replace `defaultScopes` (not additive)
 *
 * Shared by the route resolver (verifying the JWT) and the PRM endpoints
 * (publishing effective scopes), so they cannot drift.
 */
export function resolveEffectiveScopes(
  rowScopes: string[] | null | undefined,
  defaultScopes: string[],
): string[] {
  if (rowScopes == null) return [...defaultScopes];
  return [...rowScopes];
}
