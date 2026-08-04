# OAuth resource-server setup

Ladan runs each MCP server in one of four auth modes. **`api_key`**
(the default) accepts any Access grant whose surfaces include `mcp`
(see [Access model](access-model.md)), fine for machine-to-machine
clients with no end-user identity. **`none`** is open. **OAuth** validates
inbound JWTs against the deployment's configured IdP, surfaces the caller's
identity to tools, and gates per-server access by scope.
**`enterprise_oauth`** is the OAuth pipeline with Ladan's embedded
authorization server as the issuer: the enterprise IdP grants an ID-JAG
assertion and Ladan's token endpoint exchanges it for the access token
(section 9). This doc walks through the OAuth side end-to-end.

Implementation is generic per the MCP authorization spec (RFC 9728
Protected Resource Metadata + standard OAuth 2.1 JWT verification). Any
compliant IdP works. The worked example at the bottom uses Keycloak,
but Entra/Auth0/Okta/etc. set up the same way.

---

## 1. What this is

Ladan acts as an **OAuth 2.1 resource server** per RFC 9728. For each MCP
server running `auth_mode='oauth'`:

- Inbound calls on `/mcp/<slug>` must carry `Authorization: Bearer <jwt>`.
- The JWT is verified against the deployment's `OAUTH_ISSUER` (`iss` claim
  matches byte-for-byte), audience (`aud` claim), expiry, and signature
  (jose's `createRemoteJWKSet`, RS256/ES256/PS256/EdDSA).
- The verified token's standard OIDC claims (`sub`, `email`, `name`,
  `preferred_username`, `scope`) flow into a `CallerIdentity` that
  reaches every tool handler via `ctx.caller`.
- Tools personalize on it (grounding renders the email block) and
  the `audit_log` row gets `actor_kind='mcp-user'` + `actor_ref=<sub>` +
  caller email + scopes.

The protected-resource metadata is published at
`/.well-known/oauth-protected-resource` (consolidated) and
`/.well-known/oauth-protected-resource/mcp/<slug>` (per-resource), so
upstream token brokers discover the IdP and audience they need to
exchange tokens against.

## 2. When to use it

Use `auth_mode='oauth'` when the host wants tool calls to know which
human is asking: caller-aware audit, per-user personalization, or
future per-caller authorization. Use `api_key` when the caller is a
backend service and no end-user identity is involved (cron job,
provisioning script, an upstream host's own admin path).

Two servers using the same template are free to run different auth modes.

## 3. Setup checklist

### 3a. Configure deployment env

Add to `.env.local` (or your deployment secret store):

```bash
# Identity provider. The JWT's `iss` must match this exact string.
OAUTH_ISSUER=https://your-idp.example/realms/your-realm

# Optional: backchannel JWKS URL when OAUTH_ISSUER isn't reachable from
# inside the server's network. See the dual-port pattern below.
OAUTH_JWKS_URI=

# Optional: global audience override. Without it, each MCP server
# expects `aud = ${PUBLIC_BASE_URL}/mcp/${slug}` per RFC 8707.
OAUTH_AUDIENCE=

# Optional: deployment-wide default scopes inherited by every oauth-mode
# server unless that server's `required_scopes` overrides. Space-delimited.
OAUTH_DEFAULT_SCOPES=
```

Restart the dev container so `loadConfig()` re-reads and the boot
validator (`src/instrumentation.ts`) re-runs.

### 3b. Create or edit an MCP server with oauth mode

**Via the operator UI**: New MCP server → fill slug + name → set
**Authentication** dropdown to **OAuth 2.1**. Optionally toggle "Use
deployment-default scopes" off and type an explicit space-separated list.
Save.

**Via the management MCP**: call `create_server_from_template` (or
`update_mcp_server` for an existing endpoint) with the auth mode set to
`oauth` and an optional `requiredScopes` list. Leave the scopes unset to
inherit `OAUTH_DEFAULT_SCOPES`; set an empty list to explicitly disable the
scope check on this server.

### 3c. Verify discovery

```bash
curl -s http://localhost:3001/.well-known/oauth-protected-resource | jq
```

Expected: a JSON doc with `authorization_servers` listing your
`OAUTH_ISSUER`, plus a `resource_documentation` array containing your
oauth-mode server's slug and its **effective** scopes (post-inheritance).

## 4. Env reference (detailed)

| Var                    | When set                                                                                                                                                          | When unset                                                                                                                 |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `OAUTH_ISSUER`         | Required as soon as any `mcp_server` row has `auth_mode='oauth'`. Must equal the JWT's `iss` claim byte-for-byte.                                                 | Boot fails if oauth-mode rows exist (`instrumentation.ts`). Otherwise no-op.                                               |
| `OAUTH_JWKS_URI`       | Override the discovered `jwks_uri`. The verifier still uses `OAUTH_ISSUER` for `iss` checks. This only affects where signing keys are fetched from.               | Discovery walks `${OAUTH_ISSUER}/.well-known/openid-configuration` and uses the doc's `jwks_uri`.                          |
| `OAUTH_AUDIENCE`       | Every oauth-mode server expects this exact string in the `aud` claim. Useful when the IdP issues one audience per client and you have many MCP servers behind it. | Audience derived per-slug as `${PUBLIC_BASE_URL}/mcp/${slug}` (RFC 8707), which lets a broker request per-resource tokens. |
| `OAUTH_DEFAULT_SCOPES` | Space-delimited list. Inherited by every oauth-mode server whose `required_scopes` column is `NULL`.                                                              | Effective default is empty. Inheriting servers allow any authenticated caller.                                             |

### 4a. The dual-port pattern (`OAUTH_JWKS_URI`)

The most common reason to set `OAUTH_JWKS_URI`: in containerized dev, the
IdP often has two hostnames.

```
                         ┌────────────────────────────┐
   browser  ─────:8090──▶│         Keycloak           │◀──:8080───── container
   (frontchannel)        │  iss = http://...:8090/... │              (backchannel)
                         └────────────────────────────┘
```

The JWT issued to the browser carries `iss=http://keycloak.orb.local:8090/...`.
Ladan's verifier needs to fetch JWKS to validate the signature, but
Ladan runs inside a container that can only reach Keycloak on port 8080.
Setting `OAUTH_JWKS_URI` to the backchannel URL makes the verifier hit
the reachable network while still expecting the canonical issuer in
`iss`.

```bash
OAUTH_ISSUER=http://keycloak.orb.local:8090/realms/local
OAUTH_JWKS_URI=http://keycloak.orb.local:8080/realms/local/protocol/openid-connect/certs
```

`iss` validation matches byte-for-byte against `OAUTH_ISSUER`. JWKS fetch
uses `OAUTH_JWKS_URI` and never touches port 8090.

## 5. Per-server scope model

`mcp_server.required_scopes` is tri-state:

| Value                               | Effective requirement                           | Operator intent                                                                                                               |
| ----------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `NULL` (default for new oauth rows) | Inherit `OAUTH_DEFAULT_SCOPES`                  | "Same as everything else in this deployment."                                                                                 |
| `[]` (empty array)                  | No scope check, any authenticated caller passes | "Explicit override: this server is open to all signed-in users."                                                              |
| `["x", "y"]`                        | Token's `scope` claim must include every entry  | "Replace the default with these." Not additive. The operator is on the hook for re-listing baseline scopes if they want them. |

Set via the create/edit dialog's **Use deployment-default scopes** toggle
and chip input, or via the management MCP (`create_server_from_template` /
`update_mcp_server`).

The PRM endpoint always publishes the **effective** scopes (post-resolution)
under `scopes_supported`. Clients never see the inherit-vs-override
distinction.

Failure mode: a token missing any required scope yields **403** +
`WWW-Authenticate: Bearer error="insufficient_scope", scope="<missing>"`.

## 6. Audience strategy

Pick one of these consciously. They're not interchangeable from a token
broker's perspective:

**Per-slug derived (default).** Each MCP server expects
`aud = ${PUBLIC_BASE_URL}/mcp/${slug}`. RFC 8707 / MCP-spec aligned.
A broker that performs token exchange can request one audience per
downstream resource, giving you per-server token scoping. The IdP needs
an Audience mapper per MCP server.

**Global override (`OAUTH_AUDIENCE`).** Every server accepts the same
audience. Simpler when the IdP can only declare one audience per client
(common for early Keycloak setups, or when minting tokens via the
password grant for local testing). Spec-aligned but coarser: a token
that works for one server works for all of them, so you can't use
audience to separate access.

You switch later by changing env. The PRM doc adapts automatically.

## 7. Verifying the setup

After provisioning an oauth-mode server, run through these in order:

```bash
# 1. PRM consolidated doc, every oauth server's effective config
curl -s http://localhost:3001/.well-known/oauth-protected-resource | jq

# 2. Per-resource PRM doc, what a token broker hits
curl -s http://localhost:3001/.well-known/oauth-protected-resource/mcp/<slug> | jq

# 3. A `tools/call` with a real JWT
TOKEN="$(... obtain a JWT for the right audience ...)"
curl -i -X POST http://localhost:3001/mcp/<slug> \
  -H "authorization: Bearer $TOKEN" \
  -H "content-type: application/json" \
  -H "accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_chat_grounding","arguments":{}}}'
```

What to see in `docker logs ladan-dev`:

| Log line                           | Meaning                                                                                                                                           |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `oauth: jwks resolved`             | Verifier fetched / cached the IdP's signing keys. `source` says whether discovery or `OAUTH_JWKS_URI` was used. First call per issuer per 10 min. |
| `oauth: jwt verify start` (debug)  | Per-call entry. Carries `tokenAlg` + `tokenKid` (decoded from the header pre-signature-check) for diagnostics.                                    |
| `oauth: jwt verified` (info)       | Success. Logs `sub`, masked email (`<local-part-length>@<domain>`), `hasName`, `scopes`, `exp`, `iat`. Never the raw JWT or full payload.         |
| `oauth: auth resolved` (info)      | Resolver tied the verified identity to a specific slug.                                                                                           |
| `oauth: jwt verify failed` (warn)  | Verification rejected. Includes `code` + the jose error class + class message.                                                                    |
| `oauth: insufficient scope` (warn) | Token verified but missing scope(s). Logs `required`, `presented`, `missing`.                                                                     |
| `oauth: auth rejected` (warn)      | Resolver's view of the failure with slug + audience + code.                                                                                       |

## 8. Upstream token-broker integration

A typical upstream host that exchanges tokens before forwarding them to
Ladan does the following:

1. Broker fetches Ladan's PRM doc at
   `/.well-known/oauth-protected-resource/mcp/<slug>`.
2. **Same-IdP gate**: the broker compares `authorization_servers[0]`
   against the user's IdP issuer. They must match byte-for-byte
   (`http://keycloak.orb.local:8090/realms/local` is NOT the same as
   `http://localhost:8090/realms/local`). Pick one canonical hostname
   and use it everywhere.
3. Broker performs RFC 8693 token exchange against the user's IdP,
   requesting the audience Ladan's PRM advertised (per-slug URL OR the
   global `OAUTH_AUDIENCE` value).
4. Broker forwards the exchanged JWT as `Authorization: Bearer` on the
   downstream MCP call.

If the broker logs "MCP server PRM lists authorization_servers=(X) but
server is configured for issuer Y", that's the canonical issuer
mismatch described in step 2.

## 9. Enterprise-managed authorization (ID-JAG)

The broker pattern in section 8 assumes the upstream host exchanges tokens
at the same IdP that Ladan trusts. Enterprise-managed authorization (the MCP
SEP-990 extension, shipped by Okta as Cross App Access) inverts the last hop:
the enterprise IdP issues an Identity Assertion JWT Authorization Grant
(ID-JAG), and **Ladan's own embedded authorization server** exchanges it for
a Ladan-signed access token. The IdP stays the policy point for which apps
and users reach Ladan. Ladan stays the policy point for scopes and
collection reach.

Use `auth_mode='oauth'` when the calling host presents IdP-issued JWTs
directly. Use `auth_mode='enterprise_oauth'` when the calling host speaks
the ID-JAG profile (RFC 7523 jwt-bearer exchange against the resource app's
AS). Both modes share the scope model (section 5), the audience strategy
(section 6), the backing grant, and end-user access narrowing.

### 9a. How the exchange works

1. The requesting app (the MCP host) walks Ladan's PRM doc, finds
   `authorization_servers` pointing at Ladan itself, fetches
   `/.well-known/oauth-authorization-server`, and detects
   `authorization_grant_profiles_supported: ["urn:ietf:params:oauth:grant-profile:id-jag"]`.
2. The app performs RFC 8693 token exchange at the enterprise IdP with
   `requested_token_type=urn:ietf:params:oauth:token-type:id-jag`,
   `audience=<Ladan's AS issuer>`, and `resource=<the /mcp/{slug} URL>`.
3. The app POSTs the returned assertion to Ladan's token endpoint
   (`/api/oauth/token`) with
   `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer`, `assertion`,
   and `client_id`.
4. Ladan validates the assertion against the IdP's JWKS: the
   `typ: "oauth-id-jag+jwt"` header (an ordinary ID token is rejected),
   issuer, audience (Ladan's AS issuer, not the resource), expiry,
   single-use `jti` (replay protection backed by Redis), and the
   `client_id` binding between the POST parameter and the assertion claim.
5. Ladan mints an ES256 access token: `iss` = the AS issuer, `aud` = the
   `resource` claim, `sub`/`email`/`name` carried through from the
   assertion, `scope` = the assertion's scope intersected with the slug's
   effective scopes. TTL is `AS_ACCESS_TOKEN_TTL_SECONDS` (default 300).
   There are no refresh tokens. The app exchanges a fresh ID-JAG instead.
6. The app calls `/mcp/{slug}` with the minted token. The resource-server
   verifier accepts it through a local-JWKS short circuit (no HTTP
   self-call), and identity, scope gating, audit actor, and access
   narrowing behave exactly as in `oauth` mode.

Every successful mint writes an `oauth.token.issue` audit row with the
end-user as actor.

### 9b. Setup

```sh
# Issuer of the ID-JAG assertions (the enterprise IdP). Falls back to
# OAUTH_ISSUER, so a single-IdP deployment sets nothing extra.
IDJAG_TRUSTED_ISSUER=https://acme.okta.com

# Optional, mirrors OAUTH_JWKS_URI: backchannel JWKS URL for the ID-JAG
# issuer when its canonical hostname isn't reachable from the server.
# IDJAG_JWKS_URI=

# Optional allowlist of requesting-app client ids. Empty accepts any app
# the IdP granted an ID-JAG to (the IdP is the policy point).
# IDJAG_ALLOWED_CLIENT_IDS=

# Optional issuer identifier override for the embedded AS. Defaults to
# PUBLIC_BASE_URL, which is right for almost every deployment.
# AS_ISSUER=

# Optional minted-token TTL in seconds (60..3600, default 300).
# AS_ACCESS_TOKEN_TTL_SECONDS=300
```

Then create or switch an MCP server to `auth_mode='enterprise_oauth'` (UI:
the Authentication picker, API: `auth: { mode: "enterprise_oauth" }`). The
boot validator refuses startup when enterprise rows exist but neither
`IDJAG_TRUSTED_ISSUER` nor `OAUTH_ISSUER` is set.

Note on `client_id` values. The `client_id` claim the IdP embeds in the
assertion is often not the requesting app's own client id. Cross-app access
implementations mint a resource-scoped identity of the form
`<requesting-client>-at-<resource-app>` instead. Ladan byte-matches the
POSTed `client_id` against the embedded claim, so the requesting app must
send the IdP-embedded value, and an `IDJAG_ALLOWED_CLIENT_IDS` allowlist
must list that same value. Inspect one minted assertion to learn the exact
string. On mismatch, Ladan logs the asserted and posted values
(`as: client_id mismatch between assertion and token request`) to make
misconfiguration diagnosable.

Verify discovery:

```sh
curl -s $BASE/.well-known/oauth-authorization-server | jq
curl -s $BASE/api/oauth/jwks | jq
curl -s $BASE/.well-known/oauth-protected-resource/mcp/<slug> | jq .authorization_servers
```

### 9c. Signing keys and rotation

The embedded AS signs with an ES256 key stored in the `as_signing_key`
table, private half encrypted under `APP_ENCRYPTION_KEY`. The first key
generates itself at boot (or on the first JWKS fetch). To rotate:

```sh
docker exec ladan-dev bash -lc "cd /workspace && bun run as:rotate-key"
```

The old key retires but stays published in the JWKS until every token it
signed has expired, then the next rotation run prunes it. Running replicas
pick up the new key within about a minute.

### 9d. Okta (Cross App Access) registration

1. Enable the Cross App Access feature in the Okta admin console
   (Settings → Features, Early Access on some org types).
2. Expose Ladan publicly and set `PUBLIC_BASE_URL` to that origin. Okta
   fetches `/.well-known/oauth-authorization-server` during registration,
   and the AS issuer, PRM audiences, and metadata must all agree on the
   same canonical origin (the byte-for-byte issuer discipline from
   section 8 applies here too).
3. Set `IDJAG_TRUSTED_ISSUER=https://<org>.okta.com` (the org authorization
   server issues ID-JAGs, not a custom AS).
4. In Okta admin, register Ladan as a Cross App Access resource
   application using the AS issuer URL, then register the requesting app
   and enable the connection requester → Ladan for the assigned users.
5. Negative checks worth running: an unassigned user gets no ID-JAG from
   Okta, a replayed assertion returns `invalid_grant`, and an ID-JAG minted
   for a different resource is rejected at the token endpoint.

### 9e. Known consumer: Eneo SSO servers

Eneo's MCP token broker implements this exact profile. An Eneo MCP server
registered with the "SSO (via organisationens IdP)" auth type
(`auth_scope: per_user`, `exchange_protocol: id_jag`) walks Ladan's PRM doc,
runs the two legs of section 9a per signed-in user, and calls the endpoint
with the Ladan-minted token. Ladan's Eneo provisioning registers enterprise
endpoints this way automatically and wires the channel grant as the
endpoint's backing grant. See
[Per-user SSO provisioning](eneo.md#per-user-sso-provisioning-enterprise-endpoints)
for the flow and its current Eneo-side prerequisite.

Source: `src/lib/auth/as/`, `src/app/api/oauth/token/route.ts`,
`src/app/api/oauth-authorization-server/route.ts`,
`src/app/api/oauth/jwks/route.ts`, `scripts/rotate-as-key.ts`,
`tests/integration/as-token-endpoint.test.ts`,
`tests/integration/enterprise-oauth-e2e.test.ts`.

## 10. Appendix: Keycloak walkthrough

Recipe that's been verified end-to-end in this repo's dev environment.

### Realm + client

1. Run Keycloak with a canonical hostname both browser and container
   can name. In dev with OrbStack, `keycloak.orb.local` works:

   ```yaml
   # docker-compose.yml (excerpt)
   keycloak:
     image: quay.io/keycloak/keycloak:latest
     environment:
       KC_HOSTNAME: keycloak.orb.local
       KC_HOSTNAME_STRICT: "false"
       KC_HOSTNAME_BACKCHANNEL_DYNAMIC: "true"
       KEYCLOAK_ADMIN: admin
       KEYCLOAK_ADMIN_PASSWORD: admin
     ports:
       - "8090:8080" # frontchannel (browser)
       - "8080:8080" # backchannel (containers on the same docker net)
   ```

   The two host ports both point at Keycloak's internal 8080. What
   differs is which side of the docker network reaches which port.

2. Create realm `local`. Create a confidential client (e.g. `ladan`)
   with **Direct Access Grants** enabled (for password-grant test
   tokens, never enable in prod).

3. Add one of:
   - **Audience mapper (per-server)**: under Client Scopes / dedicated
     scope, add a Protocol Mapper of type _Audience_ with
     `Included Custom Audience = http://localhost:3001/mcp/<your-slug>`.
     Repeat per MCP server. Use the per-slug audience strategy.
   - **Audience mapper (global)**: same as above but set
     `Included Custom Audience = ladan` and set `OAUTH_AUDIENCE=ladan`
     on Ladan. Use the global audience strategy.

### Ladan env

```bash
OAUTH_ISSUER=http://keycloak.orb.local:8090/realms/local
OAUTH_JWKS_URI=http://keycloak.orb.local:8080/realms/local/protocol/openid-connect/certs
OAUTH_AUDIENCE=ladan   # only if you chose the global mapper above
# OAUTH_DEFAULT_SCOPES=mcp:basic
```

Restart the dev container, then provision an oauth-mode MCP server via
the UI or the management MCP.

### Obtain a test JWT (dev only)

```bash
TOKEN=$(curl -s -X POST \
  "http://keycloak.orb.local:8090/realms/local/protocol/openid-connect/token" \
  -d grant_type=password \
  -d client_id=ladan \
  -d client_secret=<your-client-secret> \
  -d username=<test-user> -d password=<test-pw> \
  -d scope="openid email profile" \
  | jq -r .access_token)
```

Never use the password grant for real users. It bypasses MFA and
exposes credentials to the relying party. This is for round-tripping
the verifier locally.

## 11. Common failures and what to look for

The `WWW-Authenticate` header on 401/403 responses carries everything
you need to diagnose. Three patterns cover almost all setup issues:

### 401: `error="invalid_audience"`

```
WWW-Authenticate: Bearer resource="...", error="invalid_audience",
  error_description="unexpected \"aud\" claim value",
  resource_metadata="http://.../.well-known/oauth-protected-resource/mcp/<slug>"
```

The token's `aud` doesn't match what Ladan expects (the PRM `resource`
field). Re-check:

- `OAUTH_AUDIENCE` env (global override) OR per-slug derivation
- The IdP's Audience mapper: make sure it's attached to the
  client scope your token request is using.

### 401: `error="invalid_issuer"`

The token's `iss` claim doesn't match `OAUTH_ISSUER` byte-for-byte. The
classic dev-bringup case is the hostname mismatch (`localhost` vs
`host.docker.internal` vs a custom orb name). The verifier doesn't
tolerate aliases. Pick one canonical issuer string and use it in:

- Ladan's `OAUTH_ISSUER` env
- The IdP's `hostname` config (so the issued tokens carry it)
- Any upstream token broker's config (same-IdP gate)

### 403: `error="insufficient_scope"`

```
WWW-Authenticate: Bearer ..., error="insufficient_scope", scope="mcp:admin"
```

The token verified, but its `scope` claim is missing one or more of the
MCP server's required scopes. The header tells you exactly which. Either
adjust the server's `required_scopes` in the edit dialog, or get the
IdP/broker to issue tokens with the right scopes.
