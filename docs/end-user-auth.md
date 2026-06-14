# End-user authentication and access policy

A grant (an API key) answers "which integration is calling and what may it
touch". This doc covers the second axis: "which human is behind that
integration, and what may that person see". Ladan enforces per-user access
without requiring the end-user to have a Ladan account. Policy is evaluated
against the identity the integration forwards or proves, not against a stored
user row.

Source: `src/lib/auth/identity/**`, `src/lib/mcp/mcp-servers.ts`
(`resolveMcpServerForRequest`), `src/lib/auth/api-keys.ts`.

## The three planes

1. **Operator plane**: the Ladan login (session or OIDC) plus the
   admin/editor/viewer roles. Governs who configures Ladan. Covered by
   [Integrations, authentication, and roles](integrations.md) and
   [OAuth setup](oauth.md).
2. **Grant plane**: the API key and its scope ceiling (surfaces, collections,
   capabilities). Covered by [Access model](access-model.md) and
   [Integrations](integrations.md).
3. **End-user plane**: the human behind a grant. The subject of this doc.

## Assurance levels

Every call resolves to one of three assurance levels for the end-user:

- **none**: no end-user. A machine-to-machine call, or a grant that does not
  trust forwarded identity.
- **asserted**: the end-user was claimed by the integration via forwarded HTTP
  headers. This is only as strong as the bearer token's secrecy and the network
  path. Any client holding the bearer can forge the header. See the threat model
  below.
- **verified**: the end-user presented a cryptographically verified OAuth2 JWT
  (an `oauth`-mode server). The only spoof-proof tier.

A grant sets a minimum assurance. Header-based grants reach `asserted` at most;
`verified` requires an `oauth`-mode server.

## Identity ingestion

### Verified (OAuth2)

`oauth`-mode servers verify the inbound JWT and read standard OIDC claims plus
the role and group claims configured by `OAUTH_ROLES_CLAIM` and
`OAUTH_GROUPS_CLAIM` (dot-paths, for example `realm_access.roles` or `groups`).
See [OAuth setup](oauth.md).

### Asserted (forwarded headers)

A grant can opt into trusting forwarded identity headers and pick one of three
standardized profiles. This is a transport-layer convention, not an MCP protocol
extension.

| Profile        | Headers                                                                                | Carries                                                       |
| -------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `openwebui`    | `X-OpenWebUI-User-Email`, `-Name`, `-Id`, `-Role`                                      | email, single role                                            |
| `eneo`         | `X-Eneo-User-Email`, `-Name`, `-Id`, `X-Eneo-Role`, `X-Eneo-Tenant-Id`, `-Tenant-Name` | email, roles (comma-separated), tenant                        |
| `forward-auth` | `X-Forwarded-User`, `-Email`, `-Groups`, `-Preferred-Username`                         | email, groups (oauth2-proxy / Authelia / Pomerium convention) |

OpenWebUI forwards these on OpenAPI tool-server calls when
`ENABLE_FORWARD_USER_INFO_HEADERS=true` (set automatically on pairing, see
[OpenWebUI integration](openwebui.md)). Eneo forwards them per-server via its
`forward_identity` flag (set automatically on pairing, see
[Eneo integration](eneo.md)).

## Per-grant policy

Set on a grant under "End-user identity & access" on the grant page, or over the
management MCP (`create_api_key` / `set_api_key_scope`, fields `userPolicy` and
`bindings`). Every field is optional and defaults to all-permissive, so existing
grants are unaffected.

- **Trust forwarded user** plus a header profile. Off by default.
- **Require an end-user**: reject calls with no identity (401
  `subject_required`).
- **Minimum assurance**: `none` or `asserted`.
- **Allowed email domains** and **allowed emails**: if set, the user must
  match one (403 `subject_forbidden`).
- **Blocked emails**: always denied, overrides the allow rules.
- **Allowed source IPs**: CIDR ranges. Binds the grant to the proxy's network
  (the strongest mitigation for the asserted tier).
- **Allowed tenants**: Eneo tenant id or name. The single-tenant boundary for a
  multi-tenant Eneo.

## Role and group access (ABAC)

One shared grant can give different users different collections. Tag collections
(`resource_tag`), then map an end-user role or group to a tag on the grant. At
request time the user's roles and groups select the matching tags, resolve to
collections, and intersect with the grant's own collection ceiling. Bindings
only ever narrow, never widen.

A user whose role or group matches no binding gets either no collections
(default) or the grant's full ceiling, per the grant's "users without a mapping"
setting.

### Bindings vs. a separate grant

Bindings express one thing only: narrow this grant's collection ceiling, per
person, within one shared integration credential. Use a binding when many people
share one grant and differ only in which subset of the same collections they see.

Mint a separate grant when audiences differ on any other axis, or need access
this grant does not have:

- different capabilities (one audience needs `file_workbench`, another only
  `knowledge`),
- different surfaces (MCP, REST, chat),
- a different endpoint, model, or prompt, or
- access that is additive rather than a subset. Bindings can only narrow, never
  widen.

The grant editor surfaces this rule: the role and group section appears only
once a grant trusts a forwarded identity, and a callout there points to creating
a separate grant when the difference is not just a narrower slice.

Worked example. A grant trusts the `eneo` profile and has two bindings:
`role hr-admin → tag hr` and `role employee → tag public`. The HR collection is
tagged `hr`, the handbook is tagged `public`. An Eneo user with role `hr-admin`
reaches the HR collection. A user with role `employee` reaches only the
handbook. A user with neither role reaches nothing.

## Audit

Every tool call records the end-user behind a shared grant: email, roles,
assurance, and source land in `audit_log.params` (`callerEmail`, `callerRoles`,
`callerAssurance`, ...). The grant's API key stays the accountable actor
(`actor_ref`); the subject rides in the params. See
[Observability and audit log](observability.md).

## Threat model

The `asserted` tier is only as strong as (1) the bearer token's secrecy and
(2) the network trust boundary. A client holding the bearer can set
`X-Forwarded-Email` or `X-OpenWebUI-User-Email` to anything. Mitigations, in
order:

1. `trustForwardedUser` is opt-in per grant and off by default. A leaked bearer
   on a non-trusting grant asserts no identity.
2. The deployment's reverse proxy (and OpenWebUI) must strip inbound
   `X-OpenWebUI-User-*` / `X-Forwarded-*` from untrusted clients and re-add them
   itself. This is a deployment prerequisite for the asserted tier.
3. Set a per-grant IP allowlist so only the integration server's egress can use
   the grant. The grant editor shows a warning whenever forwarded trust is
   enabled without one. The IP it matches is trust-anchored: it is taken from
   the `X-Forwarded-For` hop appended by your own proxy (`TRUSTED_PROXY_HOPS`,
   see [Configuration](configuration.md)), not from a client-suppliable header
   — but that anchor only holds when callers cannot bypass the proxy, so do not
   expose the app port directly alongside it.
4. For the spoof-proof tier, use an `oauth`-mode server so the end-user presents
   a verified JWT.
