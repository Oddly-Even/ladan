/**
 * Standardized forwarded-identity header profiles. A grant that opts into
 * `trustForwardedUser` picks ONE profile; the resolver
 * (`./resolve-subject.ts`) reads only that profile's header names. These are
 * transport-layer conventions (reverse-proxy / integration forwarding), NOT
 * an MCP protocol extension — the spec-compliant identity path is OAuth2
 * (`../oauth/verify.ts`).
 *
 * Profiles:
 *   - `openwebui`    — OpenWebUI's `ENABLE_FORWARD_USER_INFO_HEADERS`. Carries
 *                      a single role, no groups. Flows over Ladan's OpenAPI
 *                      tool-server projection.
 *   - `eneo`         — Eneo PR #464 (`forward_identity` per-server flag).
 *                      Carries comma-separated roles + tenant. Identity only —
 *                      Eneo never forwards `Authorization`, so this is the
 *                      `asserted` tier.
 *   - `forward-auth` — the oauth2-proxy / Authelia / Pomerium de-facto
 *                      standard. Carries groups. Use behind any
 *                      identity-aware reverse proxy.
 */

export const HEADER_PROFILES = ["openwebui", "eneo", "forward-auth"] as const;
export type HeaderProfile = (typeof HEADER_PROFILES)[number];

/**
 * The header names each profile maps to. `roles`/`groups` may be null when a
 * profile has no such header (openwebui has no groups; forward-auth has no
 * single role; only eneo carries tenant). Names are lowercased — `Headers`
 * lookups are case-insensitive, but we keep them lowercased for clarity.
 */
export type HeaderProfileMap = {
  email: string;
  name: string | null;
  id: string | null;
  preferredUsername: string | null;
  roles: string | null;
  groups: string | null;
  tenantId: string | null;
  tenantName: string | null;
};

export const HEADER_PROFILE_MAPS: Record<HeaderProfile, HeaderProfileMap> = {
  openwebui: {
    email: "x-openwebui-user-email",
    name: "x-openwebui-user-name",
    id: "x-openwebui-user-id",
    preferredUsername: null,
    roles: "x-openwebui-user-role",
    groups: null,
    tenantId: null,
    tenantName: null,
  },
  eneo: {
    email: "x-eneo-user-email",
    name: "x-eneo-user-name",
    id: "x-eneo-user-id",
    preferredUsername: null,
    roles: "x-eneo-role",
    groups: null,
    tenantId: "x-eneo-tenant-id",
    tenantName: "x-eneo-tenant-name",
  },
  "forward-auth": {
    email: "x-forwarded-email",
    name: null,
    id: "x-forwarded-user",
    preferredUsername: "x-forwarded-preferred-username",
    roles: null,
    groups: "x-forwarded-groups",
    tenantId: null,
    tenantName: null,
  },
};

/** Every header name any profile reads — for the CORS allowlist. */
export const ALL_FORWARDED_USER_HEADERS: string[] = Array.from(
  new Set(
    Object.values(HEADER_PROFILE_MAPS).flatMap((m) =>
      Object.values(m).filter((v): v is string => v !== null),
    ),
  ),
);
