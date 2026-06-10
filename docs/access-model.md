# Access model (grants, endpoints, collections)

This doc draws the access entities together: the rows behind **Endpoints**,
**Access** grants, **Collections**, and the tags and end-user bindings that
narrow them. It is the reference companion to the prose in
[MCP servers](mcp-servers.md) (the mental model) and
[End-user authentication and access policy](end-user-auth.md) (the human plane).

Source: `src/lib/db/schema.ts` (`mcp_server`, `api_key`, `collection`,
`resource_tag`, and the `api_key_*` join tables), `src/lib/auth/api-keys.ts`
(resolution), `src/lib/mcp/mcp-servers.ts` (`resolveMcpServerForRequest`).

## The three objects

| Object           | Table        | UI surface                | Owns                                                                                                |
| ---------------- | ------------ | ------------------------- | --------------------------------------------------------------------------------------------------- |
| **Endpoint**     | `mcp_server` | _Knowledge → Endpoints_   | The `/mcp/{slug}` URL, auth mode, template/embedding model, model bindings, `types` ceiling. Infra. |
| **Access grant** | `api_key`    | _Administration → Access_ | A bearer credential and its scope ceiling (which endpoints, collections, capabilities, end-users).  |
| **Collection**   | `collection` | _Knowledge → Collections_ | A knowledge universe bound to one embedding model. The thing search reaches.                        |

An **Endpoint** is a rare infra mount point. You create one only for a new auth
mode or a new embedding model. A **grant** is the day-to-day per-integration
object: one grant maps 1:1 to one AI client (an assistant, an OpenWebUI
connection, an agent). Collections "join" a universal endpoint implicitly by
sharing its embedding model, so there is no endpoint↔collection join row.

Everything a grant points at narrows access. The fan-out from `api_key`:

```
api_key (a grant)
  ├─ api_key_mcp_server ─────▶ mcp_server (Endpoint)   only when scopeKind='restricted'
  ├─ api_key_collection ─────▶ collection              the collection ceiling
  ├─ api_key_user_binding ───▶ resource_tag ─▶ collection   ABAC: role/group claim → tagKey
  ├─ capabilityScope (jsonb), toolExposure (enum)      tool bundles + exposure mode, inline
  ├─ end-user policy columns                           trustForwardedUser, minAssurance, ip/email rules
  └─ resource_tag (resourceType='api_key')             freeform grant tags, separate from groupLabel

mcp_server (Endpoint)
  └─ embeddingModelId ─▶ embedding_model ◀─ embedding_model_id ─ collection
     (a universal endpoint reaches every collection of its embedding model — no join row)
```

The end-user / auth plane is the middle three branches: `api_key_user_binding`
(role/group ABAC) and the inline end-user policy columns. It is a first-class
part of the access model, layered on top of the grant ceiling and detailed
under [End-user plane](#end-user-plane-subject) below.

## Endpoint (`mcp_server`)

A separately-addressable MCP endpoint at `/mcp/{slug}`. Two kinds:

- **`universal`** — auto-provisioned, keyed by `embeddingModelId` (+ `authMode`).
  Exposes the full tool surface over **all** collections of that model, resolved
  dynamically at request time. No template, no per-collection rows. At most one
  per `(embedding_model_id, auth_mode)` (partial unique index). This is what
  most grants reach.
- **`template`** — driven by `templateId` + `parameterValues` (e.g. the
  `management` control-plane template), or a freeform row whose tools live as
  `mcp_server_tool` rows.

Key columns:

| Column              | Meaning                                                                                        |
| ------------------- | ---------------------------------------------------------------------------------------------- |
| `authMode`          | `api_key` (bearer), `oauth` (JWT against `OAUTH_ISSUER`), or `none` (open).                    |
| `requiredScopes`    | OAuth scope gate. `NULL` inherits `OAUTH_DEFAULT_SCOPES`, `[]` means any authenticated caller. |
| `embeddingModelId`  | Set only for `universal` rows. The model whose collections this endpoint searches.             |
| `externallyManaged` | Lifecycle hint (a paired/provisioned row). Not an authz gate.                                  |

Only `api_key`-mode endpoints are governed by grants. `oauth` and `none`
endpoints carry their own caller identity (or none) and ignore the `api_key`
tables entirely.

## Access grant (`api_key`)

A first-class bearer credential. Resolution is two-stage: an indexed
`tokenLookupPrefix` equality probe (first 12 chars of cleartext), then an
argon2 verify of the surviving candidate against `tokenHash`. Revocation is soft
(`revokedAt`) so audit history stays attached; rotation overwrites the hash
atomically.

A grant narrows access on several **independent** axes, all intersected at
request-build time:

| Axis              | Columns / tables                               | Meaning                                                                                                                                                                                                                                               |
| ----------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Server**        | `scopeKind` + `api_key_mcp_server`             | `all` ⇒ accepted by every `api_key`-mode **data** endpoint. `restricted` ⇒ only the endpoints in the join table. System endpoints (`management`, `grounding`) are never implicit: they always require an explicit join row, whatever the `scopeKind`. |
| **Collection**    | `api_key_collection`                           | Rows present ⇒ retrieval is clamped to exactly these collections. **Absent ⇒ unrestricted.**                                                                                                                                                          |
| **Capability**    | `capabilityScope` (jsonb)                      | The tool bundles (`knowledge`, `file_workbench`, …) the grant may exercise. `null` ⇒ all.                                                                                                                                                             |
| **Tool exposure** | `toolExposure`                                 | `flat` (list all), `discovery` (Tool Search handshake), or `code` (code-mode sandbox). Per-client property.                                                                                                                                           |
| **End-user**      | inline policy columns + `api_key_user_binding` | Which human behind the integration may call, and what they see. See below.                                                                                                                                                                            |

Two metadata columns drive the `/api-keys` list, never authz:

- `origin` — who minted the grant (`manual`, `eneo`, `openwebui`,
  `external-knowledge`, `config`). Backs the origin facet.
- `groupLabel` — the parent object the grant belongs to (an Eneo assistant, an
  OpenWebUI connection). `null` ⇒ "Ungrouped". The primary collapsible-group
  axis.

`provisioning` is its own axis: a provisioning key carries **no** MCP-server
access and grants nothing on `/mcp/{slug}`. It only authorizes the
collection-provisioning REST routes (`POST /api/collections`,
`GET /api/collections/{slug}/mcp`) an external knowledge provider presents.

## End-user plane (subject)

A grant is the integration credential; these columns enforce **which human**
behind it may use it. Claim-based — the end-user need not exist as a Ladan row.
All default to the all-permissive shape, so a grant with none of these set
behaves as a plain machine credential. Full treatment in
[End-user authentication and access policy](end-user-auth.md).

| Column                                     | Meaning                                                                               |
| ------------------------------------------ | ------------------------------------------------------------------------------------- |
| `trustForwardedUser`                       | Read forwarded identity headers (the `asserted` tier). Off by default.                |
| `forwardedHeaderProfile`                   | `openwebui` \| `eneo` \| `forward-auth`. Only meaningful when trust is on.            |
| `requireUser`                              | Reject calls that present no end-user.                                                |
| `minAssurance`                             | `none` \| `asserted` \| `verified`. Minimum identity assurance the subject must meet. |
| `userAllow/DenyEmails`, `userAllowDomains` | Email allow/deny rules (deny always wins).                                            |
| `allowedTenants`                           | Allowed Eneo tenant id/name. `NULL` ⇒ any tenant.                                     |
| `ipAllowCidrs`                             | Source-IP CIDR allowlist. `NULL` ⇒ any IP.                                            |
| `unmappedUserAccess`                       | `none` (default) or `ceiling` — what an end-user matching no binding gets.            |

### ABAC bindings (`api_key_user_binding`)

One shared grant can give different users different collections. A binding maps
an end-user `role` or `group` claim value to a collection **`tagKey`**. At
request time the subject's roles ∪ groups select the matching bindings; the
union of their `tagKey`s resolves through `resource_tag`
(`resourceType='collection'`) to a collection set that is **intersected** with
the grant's own ceiling. Bindings are pure narrowing — they can never widen a
grant past its `api_key_collection` ceiling. Absent ⇒ ABAC inactive (every
authorized end-user sees the full ceiling).

## Tags (`resource_tag`)

A polymorphic tag table keyed by `(resourceType, resourceId)` with no FK, so one
table tags collections, sources, MCP servers, and grants alike. Two roles in the
access model:

- `resourceType='collection'` — the **target** of ABAC bindings (`tagKey` above).
  Tag collections by purpose (`hr`, `public`), then bind end-user roles to those
  tags.
- `resourceType='api_key'` — freeform **grant** tags, independent of the
  single-valued `groupLabel`.

`kind` is `system` (set by a minting path) or `user` (operator-applied).

## Collection (`collection`)

The knowledge universe. Bound to exactly one active `embedding_model_id`, which
is what determines the universal endpoint it is reachable through. Notable
columns:

- `externallyManaged` — provisioned by an upstream integration; the operator can
  still edit/delete but the UI collapses these into an accordion.
- `mcpApiKeyId` — the per-collection retrieval grant minted when an external
  provider provisioned the collection over `POST /api/collections`. Scoped to
  this one collection. `set null` on key delete (the collection outlives a
  revoked token).

The embedding-storage tiers behind a collection (`ce_*` tables, the reconcile
worker, model migrations) are a retrieval-internals concern documented in
[Architecture](architecture.md), not part of the access model.

## How a request resolves

For an `api_key`-mode `/mcp/{slug}` call:

1. **Authenticate** the bearer → an `api_key` row (prefix probe + argon2).
2. **Server check** — `scopeKind='all'` (data endpoints only), or this endpoint
   is in `api_key_mcp_server`. System endpoints (`management`, `grounding`)
   reject global keys without an explicit join row. Otherwise reject.
3. **Resolve the tool surface** for the endpoint (universal ⇒ all collections of
   its embedding model; template ⇒ materialized tools).
4. **Narrow** by the grant's `capabilityScope` (bundles) and `api_key_collection`
   (collections). A tool clamped to zero collections is dropped.
5. **End-user gate** — if the grant trusts/requires a subject, resolve identity,
   enforce assurance/email/IP/tenant rules, then apply `api_key_user_binding`
   ABAC to further intersect the collection set.
6. **Exposure** — present the surviving tools per `toolExposure`
   (`flat`/`discovery`/`code`).

Each axis only ever **removes** access. A grant can never reach a collection
outside its ceiling, and a binding can never widen past it.
