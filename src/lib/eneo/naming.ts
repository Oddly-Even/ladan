/**
 * Naming for Ladan MCP servers as registered in Eneo. The brand prefix lives
 * here (not inline in pairing or the UI) so the default is defined once and the
 * operator-set override in the pair dialog can fall back to it consistently.
 */

/** Prefix on a server's default Eneo name so it's identifiable as Ladan's. */
export const LADAN_BRAND = "Ladan";

/**
 * Default name a Ladan server gets in Eneo when the operator sets no override —
 * the brand plus the server's own name (e.g. `Ladan · Management`). Eneo's MCP
 * list mixes servers from many sources, so the prefix disambiguates.
 */
export function defaultEneoServerName(ladanName: string): string {
  return `${LADAN_BRAND} · ${ladanName}`;
}
