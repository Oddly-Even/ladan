# End-user authentication and access policy

A grant (an API key) answers "which integration is calling and what may it
touch". This doc covers the second axis: "which human is behind that
integration, and what may that person see". Ladan enforces per-user access
without requiring the end-user to have a Ladan account. Access is narrowed
against the identity the integration proves with a verified OAuth2 JWT, not
against a stored user row.

Source: `src/lib/auth/identity/bindings.ts`, `src/lib/auth/oauth/**`,
`src/lib/runtime/resolve.ts` (`resolveRuntimeChannelForRequest`),
`src/lib/auth/api-keys.ts` (`narrowCollectionCeilingForSubject`).

## The three planes

1. **Operator plane**: the Ladan login (session or OIDC) plus the
   admin/editor/viewer roles. Governs who configures Ladan. Covered by
   [Integrations, authentication, and roles](integrations.md) and
   [Enterprise SSO](oauth.md).
2. **Grant plane**: the API key and its scope ceiling (surfaces, collections,
   capabilities). Covered by [Access model](access-model.md) and
   [Integrations](integrations.md).
3. **End-user plane**: the human behind a grant. The subject of this doc.

## Assurance levels

A call resolves to one of two assurance levels for the end-user:

- **none**: no end-user. A machine-to-machine call on an `api_key` channel, or
  an anonymous public channel (`credential_mode: none`). The channel grant's
  own ceiling is the whole story.
- **verified**: the end-user presented a cryptographically verified OAuth2 JWT
  (an `enterprise_oauth` channel). The only spoof-proof tier, and the only one
  that can narrow per user.

There is no header-forwarded "asserted" tier. An end-user identity is only ever
honoured when it arrives as a verified JWT, so a leaked bearer can never forge a
subject.

## Identity ingestion (OAuth2)

An `enterprise_oauth` channel verifies the inbound JWT, minted by Ladan's
embedded authorization server from an ID-JAG assertion, and reads standard OIDC
claims plus the role and group claims configured by `OAUTH_ROLES_CLAIM` and
`OAUTH_GROUPS_CLAIM` (dot-paths, for example `realm_access.roles` or `groups`,
see [Configuration](configuration.md)). The token endpoint replicates those
claim paths from the IdP's assertion into the minted token, so a minted token
carries the same roles and groups the IdP asserted. The wire setup is in
[Enterprise SSO](oauth.md). The resolved roles and groups drive the ABAC
bindings below.

## Role and group access (ABAC)

One shared corpus can give different verified users different collections. The
mechanism has two halves:

1. The **channel's grant**. Every service channel resolves to exactly one grant
   (`service_channel.api_key_id`), and on an `enterprise_oauth` channel that
   grant supplies the collection ceiling and the bindings. There is no separate
   backing-grant selection, and no unscoped case: the ceiling is always the
   channel grant's. The grant's bearer is never presented on the SSO path. The
   verified user is the actor.
2. **Bindings** on that grant: tag collections with a domain tag
   (`resource_tag` with `scope='domain'`, the "Domäntagg" action or
   `set_collection_tags scope: "domain"`), then map an end-user role or group to a
   tag. At request time the verified JWT's roles and groups select the matching
   tags, resolve to collections, and intersect with the grant's own collection
   ceiling. Bindings only ever narrow, never widen. Bindings resolve domain tags
   only, so a content (filtering) tag sharing a key never grants access. See
   [Tagging](./tagging.md).

A user whose role or group matches no binding gets either no collections
(default) or the grant's full ceiling, per the grant's "users without a mapping"
setting (`unmappedUserAccess`).

Set bindings on the grant under "End-user access" on the grant page, or over the
management MCP (`create_api_key` / `set_api_key_scope`, fields `bindings` and
`unmappedUserAccess`). On a service-owned channel grant the scope op is
rejected, and the dedicated `set_api_key_access_mapping` op edits the end-user
plane alone, see [Knowledge services](./services.md).

### Bindings vs. a separate service

Bindings express one thing only: narrow this channel's collection ceiling, per
person, within one shared channel. Use a binding when many people share one
channel and differ only in which subset of the same collections they see.

Publish a separate service (with its own channel and grant) when audiences
differ on any other axis, or need access this channel does not have:

- different capabilities (one audience needs `file_workbench`, another only
  `knowledge`),
- different surfaces (MCP, REST, chat),
- a different destination, model, or prompt, or
- access that is additive rather than a subset. Bindings can only narrow, never
  widen.

The grant editor surfaces this rule with a callout in the role and group
section.

Worked example. A service's channel grant scopes its ceiling to the HR
collection (tagged `hr`) and the handbook (tagged `public`), with two bindings:
`role hr-admin → tag hr` and `role employee → tag public`. The channel is
published with an SSO destination (`enterprise_oauth`). A verified user with
role `hr-admin` reaches the HR collection. A user with role `employee` reaches
only the handbook. A user with neither role reaches nothing (the default
`unmappedUserAccess`).

## Audit

Every tool call records the verified end-user behind a shared grant: email,
roles, and source land in `audit_log.params` (`callerEmail`, `callerRoles`,
`callerAssurance`, ...). The channel stays the accountable actor (`actor_ref`).
The subject rides in the params. See
[Observability and audit log](observability.md).

## Threat model

Because the only end-user tier is `verified`, the integrity of per-user
narrowing rests on the OAuth2 verification chain (signature, issuer, audience,
expiry), not on a network trust boundary. A client holding a bearer cannot
assert a subject: there is no header path to forge. The remaining prerequisites
are the standard OIDC ones, covered in [Enterprise SSO](oauth.md):

1. `IDJAG_TRUSTED_ISSUER` (or its `OAUTH_ISSUER` fallback) points at a trusted
   IdP and its JWKS is reachable.
2. Each channel validates its own audience, the channel URL
   `${PUBLIC_BASE_URL}/mcp/runtime/{channelRef}` (or the deployment-wide
   `OAUTH_AUDIENCE` override), plus any required scopes.
3. `OAUTH_ROLES_CLAIM` / `OAUTH_GROUPS_CLAIM` name claims the IdP actually
   controls, so a user cannot self-assign a role that a binding trusts.
