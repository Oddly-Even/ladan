# Enterprise SSO (ID-JAG)

Ladan has one OAuth mode: a published service channel with
`credential_mode = 'enterprise_oauth'`. Callers on such a channel present a
short-lived access token that **Ladan's embedded authorization server** minted
from an Identity Assertion JWT Authorization Grant (ID-JAG, the MCP SEP-990
enterprise-managed-authorization profile, shipped by Okta as Cross App
Access). The enterprise IdP stays the policy point for which apps and users
reach Ladan. Ladan stays the policy point for scopes and collection reach.

There is no external-issuer resource-server mode. Ladan never accepts
IdP-issued access tokens directly on an MCP surface: every SSO call carries a
token from Ladan's own token endpoint. The other credential modes (`api_key`,
`none`) carry no end-user identity and are described in
[Runtime endpoints](./runtime-endpoint.md). What a verified identity is used
for (per-user collection narrowing) is described in
[End-user auth](./end-user-auth.md).

## 1. Getting an SSO channel

There is no auth-mode dropdown. A channel's `credential_mode` is derived at
publish time from the destination choice: publishing a service to a
destination whose adapter brokers per-user tokens produces an
`enterprise_oauth` channel. Today that is the Eneo integration with per-user
SSO selected in the service builder's Destination step. See
[Knowledge services](./services.md) and
[Eneo per-user SSO provisioning](./eneo.md#per-user-sso-provisioning-enterprise_oauth-channels).

The channel serves at `/mcp/runtime/{channelRef}`, and that URL is also the
token audience. The channel's own grant supplies the collection ceiling and
the ABAC bindings. There is no separate backing-grant selection step.

## 2. How the exchange works

1. The requesting app (the MCP host) gets a 401 from
   `/mcp/runtime/{channelRef}` whose `WWW-Authenticate` header points at the
   channel's Protected Resource Metadata,
   `/.well-known/oauth-protected-resource/mcp/runtime/{channelRef}`. The PRM
   names Ladan itself under `authorization_servers`.
2. The app fetches `/.well-known/oauth-authorization-server` and detects
   `authorization_grant_profiles_supported: ["urn:ietf:params:oauth:grant-profile:id-jag"]`.
3. The app performs RFC 8693 token exchange at the enterprise IdP with
   `requested_token_type=urn:ietf:params:oauth:token-type:id-jag`,
   `audience=<Ladan's AS issuer>`, and `resource=<the channel URL>`.
4. The app POSTs the returned assertion to Ladan's token endpoint
   (`/api/oauth/token`) with
   `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer`, `assertion`, and
   `client_id`.
5. Ladan validates the assertion against the IdP's JWKS: the
   `typ: "oauth-id-jag+jwt"` header (an ordinary ID token is rejected),
   issuer, audience (Ladan's AS issuer, not the channel), expiry, single-use
   `jti` (replay protection backed by Redis), and the `client_id` binding
   between the POST parameter and the assertion claim. The assertion's
   `resource` claim must match exactly one `enterprise_oauth` channel's
   audience.
6. Ladan mints an ES256 access token: `iss` = the AS issuer, `aud` = the
   channel URL, `sub`/`email`/`name` carried through from the assertion, and
   the deployment's role and group claim paths replicated so ABAC narrowing
   sees minted tokens exactly like IdP tokens. `scope` is
   `OAUTH_DEFAULT_SCOPES` intersected with the assertion's `scope` downscope
   (with no deployment defaults, the assertion's scopes mint as-is). TTL is
   `AS_ACCESS_TOKEN_TTL_SECONDS` (default 300). There are no refresh tokens.
   The app exchanges a fresh ID-JAG instead.
7. The app calls `/mcp/runtime/{channelRef}` with the minted token. The
   verifier accepts it through a local-JWKS short circuit (no HTTP
   self-call), checks the channel's effective required scopes, and narrows
   the channel grant's collection ceiling to the verified user.

Every successful mint writes an `oauth.token.issue` audit row with the
end-user as actor and the channel as target.

## 3. Setup

```sh
# Issuer of the ID-JAG assertions (the enterprise IdP). Falls back to
# OAUTH_ISSUER, so a single-IdP deployment sets nothing extra.
IDJAG_TRUSTED_ISSUER=https://acme.okta.com

# Optional: backchannel JWKS URL for the ID-JAG issuer when its canonical
# hostname isn't reachable from the server's network (see section 8).
# IDJAG_JWKS_URI=

# Optional allowlist of requesting-app client ids. Empty accepts any app
# the IdP granted an ID-JAG to (the IdP is the policy point).
# IDJAG_ALLOWED_CLIENT_IDS=

# Optional issuer identifier override for the embedded AS. Defaults to
# PUBLIC_BASE_URL, which is right for almost every deployment.
# AS_ISSUER=

# Optional minted-token TTL in seconds (60..3600, default 300).
# AS_ACCESS_TOKEN_TTL_SECONDS=300

# Optional deployment-wide default scopes (space-delimited), inherited by
# every SSO channel whose required_scopes is NULL. See section 4.
# OAUTH_DEFAULT_SCOPES=
```

Restart so `loadConfig()` re-reads and the boot guard re-runs. The boot guard
(`src/lib/auth/oauth/boot.ts`, run from `src/instrumentation.ts`) refuses
startup (exit code 78, `EX_CONFIG`) when `enterprise_oauth` channels exist but
neither `IDJAG_TRUSTED_ISSUER` nor `OAUTH_ISSUER` is set. A misconfigured SSO
deployment fails loud at deploy time instead of silently at runtime.
`OAUTH_ISSUER` survives only as the fallback for `IDJAG_TRUSTED_ISSUER` here
(it also names the operator-login OIDC issuer together with
`OAUTH_CLIENT_ID`, a separate plane).

`OAUTH_CLOCK_TOLERANCE_SECONDS` (default 30) bounds the clock skew tolerated
on `exp`/`nbf` for both the assertion and the minted token. The full env table
is in [Configuration](./configuration.md).

Note on `client_id` values. The `client_id` claim the IdP embeds in the
assertion is often not the requesting app's own client id. Cross App Access
implementations mint a resource-scoped identity of the form
`<requesting-client>-at-<resource-app>` instead. Ladan byte-matches the POSTed
`client_id` against the embedded claim, so the requesting app must send the
IdP-embedded value, and an `IDJAG_ALLOWED_CLIENT_IDS` allowlist must list that
same value. Inspect one minted assertion to learn the exact string. On
mismatch, Ladan logs both values
(`as: client_id mismatch between assertion and token request`) to make
misconfiguration diagnosable.

## 4. Scope model

`service_channel.required_scopes` is tri-state:

| Value              | Effective requirement                          | Operator intent                                                                                                               |
| ------------------ | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `NULL` (default)   | Inherit `OAUTH_DEFAULT_SCOPES`                 | "Same as everything else in this deployment."                                                                                 |
| `[]` (empty array) | No scope check, any verified caller passes     | "Explicit override: this channel is open to all signed-in users."                                                             |
| `["x", "y"]`       | Token's `scope` claim must include every entry | "Replace the default with these." Not additive. The operator is on the hook for re-listing baseline scopes if they want them. |

The check runs in `resolveRuntimeChannelForRequest`. The channel PRM publishes
the **effective** scopes (post-resolution) under `scopes_supported`, so
clients never see the inherit-vs-override distinction.

The token endpoint mints from the deployment default only: granted scope is
`OAUTH_DEFAULT_SCOPES` intersected with the assertion's downscope. A channel
whose `required_scopes` names a scope outside the deployment default will
therefore reject Ladan-minted tokens. Keep channel-level scope requirements a
subset of `OAUTH_DEFAULT_SCOPES`.

Failure mode: a token missing any required scope yields **403** +
`WWW-Authenticate: Bearer error="insufficient_scope", scope="<missing>"`.

## 5. Audience

Each SSO channel is its own resource: the expected `aud` is the channel URL,
`${PUBLIC_BASE_URL}/mcp/runtime/{channelRef}` (RFC 8707). A token minted for
one channel is rejected at every other channel.

`OAUTH_AUDIENCE` overrides this deployment-wide: every channel then expects
that one string, and a token that works on one channel works on all of them.
Both the token endpoint's resource resolution and the runtime verifier read
the same derivation (`audienceForChannel` in `src/lib/runtime/resolve.ts`), so
mint and verify never disagree.

## 6. Role and group claims

`OAUTH_ROLES_CLAIM` and `OAUTH_GROUPS_CLAIM` are dot-paths naming the JWT
claims that carry end-user role and group names (for example
`realm_access.roles` or `groups`). The token endpoint copies those claim paths
verbatim from the verified ID-JAG into the minted token, and the runtime
verifier extracts them into the caller identity. The resolved roles and groups
drive the per-user ABAC bindings described in
[End-user auth](./end-user-auth.md).

## 7. Signing keys and rotation

The embedded AS signs with an ES256 key stored in the `as_signing_key` table,
private half encrypted under `APP_ENCRYPTION_KEY`. The first key generates
itself at boot (or on the first JWKS fetch). To rotate:

```sh
docker exec ladan-dev bash -lc "cd /workspace && bun run as:rotate-key"
```

The old key retires but stays published in the JWKS until every token it
signed has expired, then the next rotation run prunes it. Running replicas
pick up the new key within about a minute.

## 8. Backchannel JWKS (`IDJAG_JWKS_URI`)

Validating an assertion requires the enterprise IdP's signing keys. By
default, discovery walks
`${IDJAG_TRUSTED_ISSUER}/.well-known/openid-configuration` and uses the doc's
`jwks_uri`. In containerized deployments the canonical issuer hostname is
sometimes unreachable from inside the server's network (the classic dual-port
dev setup, air-gapped networks, or an issuer without OIDC discovery). Set
`IDJAG_JWKS_URI` to a reachable JWKS URL. Issuer validation still matches the
assertion's `iss` byte-for-byte against `IDJAG_TRUSTED_ISSUER`. The override
only changes where signing keys are fetched from.

The minted access tokens never need an external JWKS fetch: the runtime
verifier resolves the embedded AS's keys locally.

## 9. Verifying the setup

After publishing an SSO channel, run through these in order:

```bash
# 1. AS metadata: token endpoint + the id-jag grant profile
curl -s $BASE/.well-known/oauth-authorization-server | jq

# 2. The AS JWKS the minted tokens verify against
curl -s $BASE/api/oauth/jwks | jq

# 3. The channel's PRM doc: resource, authorization_servers, effective scopes.
#    404 for api_key channels and unknown refs.
curl -s $BASE/.well-known/oauth-protected-resource/mcp/runtime/<channelRef> | jq

# 3b. The deployment-root PRM doc generic clients probe first: the embedded
#     AS and the deployment-default scopes. Same 404 gate as the AS metadata.
curl -s $BASE/.well-known/oauth-protected-resource | jq

# 4. Exchange an ID-JAG for an access token
curl -s -X POST $BASE/api/oauth/token \
  -d grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer \
  -d assertion=<id-jag> \
  -d client_id=<idp-embedded client_id> | jq

# 5. A tools/call with the minted token
curl -i -X POST $BASE/mcp/runtime/<channelRef> \
  -H "authorization: Bearer <access_token>" \
  -H "content-type: application/json" \
  -H "accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_chat_grounding","arguments":{}}}'
```

What to see in the logs:

| Log line                               | Meaning                                                                                                        |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `oauth: jwks resolved`                 | The ID-JAG issuer's signing keys were fetched or cached. `source` says whether discovery or the override won.  |
| `as: assertion verification failed`    | The ID-JAG was rejected (wrong `typ`, signature, issuer, audience, or expiry). Carries the jose error class.   |
| `as: assertion replay rejected` (warn) | Single-use `jti` seen twice.                                                                                   |
| `as: no SSO channel for resource`      | The assertion's `resource` claim matches no `enterprise_oauth` channel's audience.                             |
| `oauth: jwt verified` (info)           | The minted token verified at the channel. Logs `sub`, masked email, `scopes`, `exp`, `iat`. Never the raw JWT. |
| `runtime: sso auth resolved` (info)    | The channel resolved the verified identity and narrowed the grant's ceiling.                                   |
| `runtime: sso auth rejected` (warn)    | The channel rejected the token, with `channelRef`, `audience`, and error code.                                 |

## 10. Okta (Cross App Access) registration

1. Enable the Cross App Access feature in the Okta admin console
   (Settings, then Features, Early Access on some org types).
2. Expose Ladan publicly and set `PUBLIC_BASE_URL` to that origin. Okta
   fetches `/.well-known/oauth-authorization-server` during registration, and
   the AS issuer, channel audiences, and metadata must all agree on the same
   canonical origin. Issuer strings match byte-for-byte, so pick one canonical
   hostname and use it everywhere.
3. Set `IDJAG_TRUSTED_ISSUER=https://<org>.okta.com` (the org authorization
   server issues ID-JAGs, not a custom AS).
4. In Okta admin, register Ladan as a Cross App Access resource application
   using the AS issuer URL, then register the requesting app and enable the
   connection requester to Ladan for the assigned users.
5. Negative checks worth running: an unassigned user gets no ID-JAG from
   Okta, a replayed assertion returns `invalid_grant`, and an ID-JAG minted
   for a different resource is rejected at the token endpoint.

## 11. Known consumer: Eneo SSO channels

Eneo's MCP token broker implements this exact profile. An Eneo MCP server
registered with the "SSO (via organisationens IdP)" auth type
(`auth_scope: per_user`, `exchange_protocol: id_jag`) walks the channel's PRM
doc, runs the two exchange legs of section 2 per signed-in user, and calls the
channel URL with the Ladan-minted token. Publishing a service to an Eneo
destination with per-user SSO registers this automatically: Ladan stores no
credential in Eneo, and the channel's own grant supplies the ceiling and the
ABAC bindings each verified user is narrowed against. See
[Per-user SSO provisioning](./eneo.md#per-user-sso-provisioning-enterprise_oauth-channels).

## 12. Common failures

**Token endpoint** (RFC 6749 JSON error bodies):

- `invalid_grant`: the assertion is malformed, expired, replayed, carries the
  wrong `typ` header (an ordinary ID token or access token), or its
  `resource` claim matches no `enterprise_oauth` channel's audience.
- `invalid_client`: the POSTed `client_id` differs from the assertion's
  `client_id` claim (see the note in section 3).
- `unauthorized_client`: the client id is not in `IDJAG_ALLOWED_CLIENT_IDS`.
- HTTP 404 from `/api/oauth/token`, the AS metadata, the AS JWKS, or a
  channel PRM: no ID-JAG issuer is configured on this deployment.

**Channel** (401/403 with a `WWW-Authenticate` header carrying the error code
and a `resource_metadata` pointer at the channel's PRM):

- `invalid_token` (401): expired or malformed token, an unknown or archived
  channel ref, or a bearer that is not this channel's credential. Unknown
  refs and wrong credentials return the same shape on purpose, so the
  endpoint never enumerates which refs exist.
- audience mismatch (401): the token was minted for a different channel, or
  `OAUTH_AUDIENCE` is set on one side of the exchange only. Re-check the PRM
  `resource` field against the token's `aud`.
- `insufficient_scope` (403): the token verified but misses a required
  scope. The header names the missing scopes. Check the channel's
  `required_scopes` and remember the mint intersects `OAUTH_DEFAULT_SCOPES`
  with the assertion's downscope (section 4).

**Boot**: the process exits with code 78 when `enterprise_oauth` channels
exist and neither `IDJAG_TRUSTED_ISSUER` nor `OAUTH_ISSUER` is set.

Source: `src/lib/auth/as/`, `src/lib/auth/oauth/`, `src/lib/runtime/resolve.ts`,
`src/app/api/oauth/token/route.ts`,
`src/app/api/oauth-authorization-server/route.ts`,
`src/app/api/oauth/jwks/route.ts`,
`src/app/api/oauth-protected-resource/mcp/runtime/[channelRef]/route.ts`,
`scripts/rotate-as-key.ts`, `tests/integration/as-token-endpoint.test.ts`,
`tests/integration/enterprise-oauth-e2e.test.ts`.
