# Access model (grants, endpoints, collections)

This doc draws the access entities together: the rows behind **Endpoints**,
**Access** grants, **Collections**, and the tags and end-user bindings that
narrow them. It is the reference companion to the prose in
[MCP servers](mcp-servers.md) (the mental model) and
[End-user authentication and access policy](end-user-auth.md) (the human plane).

## The three objects

| Object           | Table        | UI surface                | Owns                                                                                   |
| ---------------- | ------------ | ------------------------- | -------------------------------------------------------------------------------------- |
| **Endpoint**     | `mcp_server` | _Knowledge → Endpoints_   | The `/mcp/{slug}` URL, auth mode, template/embedding model, model bindings. Transport. |
| **Access grant** | `api_key`    | _Administration → Access_ | A bearer credential and its scope (surfaces, collections, capabilities, end-users).    |
| **Collection**   | `collection` | _Knowledge → Collections_ | A knowledge universe bound to one embedding model. The thing search reaches.           |

One sentence each:

- An **Endpoint** is pure transport: a mount point with an auth mode. It
  carries **no per-grant access decisions**. Paired knowledge endpoints appear
  by themselves at collection creation. You create one by hand only for a new
  collection grouping, auth mode, or template surface.
- A **grant** is THE access object and the day-to-day per-integration row. One
  grant maps 1:1 to one AI client (an assistant, an OpenWebUI connection, an
  agent, a published chat). Everything about "who reaches what" lives here.
- A **Collection** is referenced by endpoints explicitly: its slug sits in
  their template `parameterValues`. Its paired endpoint is recorded on
  `collection.paired_mcp_server_id`.

The fan-out from `api_key`:

```
api_key (a grant)
  ├─ surfaces (jsonb)                                  WHERE the bearer is valid: mcp / rest / chat
  ├─ api_key_collection ─────▶ collection              the collection ceiling (absent ⇒ all)
  ├─ capabilityScope (jsonb)                           tool bundles, inline
  ├─ api_key_user_binding ───▶ resource_tag ─▶ collection   ABAC: role/group claim → tagKey
  ├─ end-user policy columns                           trustForwardedUser, minAssurance, ip/email rules
  └─ resource_tag (resourceType='api_key')             freeform grant tags, separate from groupLabel

mcp_server (Endpoint)
  └─ parameterValues.collections ─▶ collection slugs (explicit, per template)
collection ─ pairedMcpServerId ─▶ mcp_server            the knowledge endpoint minted with the collection

completion_endpoint ─ grantId ─▶ api_key               a published chat consumes the same scope object
```

Every axis only ever **narrows**. There is no server axis: any `api_key`-mode
endpoint accepts any grant whose surfaces include `mcp`. What the caller sees
there is the endpoint's universe intersected with the grant's own ceiling.

## Surfaces (`api_key.surfaces`)

Where the grant's bearer is valid. A set, not an enum (a grant serves MCP and
REST at once when both are checked).

| Surface | Gates                                                                                                       |
| ------- | ----------------------------------------------------------------------------------------------------------- |
| `mcp`   | `/mcp/{slug}` (Streamable HTTP) and its REST/OpenAPI projection (`/mcp/{slug}/openapi.json`, `/tools/{n}`). |
| `rest`  | The REST data plane: upload staging (`/api/uploads`) and push data sources (`/api/sources/{id}/documents`). |
| `chat`  | Internal: the grant a completion endpoint owns. Every wire gate rejects this bearer. **Exclusive.**         |

A bearer presented outside its surfaces gets `insufficient_scope` (403). A chat
grant's bearer is minted and discarded: only the endpoint's runtime consumes its
scope.

## Endpoint (`mcp_server`)

A separately-addressable MCP endpoint at `/mcp/{slug}`. Every endpoint is
template-backed:

- **Paired knowledge endpoints** auto-provision with their collection
  (`ensurePairedKnowledgeEndpoint`, slug `kb-<collection-slug>`), scoped to
  exactly that collection. This is what most grants reach.
- **`template`** is driven by `templateId` + `parameterValues` (the
  `management` control plane, `file-workbench`, `feeds`, …).

Freeform endpoints (per-row tool tables) no longer exist. A check constraint
(`mcp_server_template_requires_template_id`) enforces the shape.

Key columns:

| Column              | Meaning                                                                                        |
| ------------------- | ---------------------------------------------------------------------------------------------- |
| `authMode`          | `api_key` (bearer), `oauth` (JWT against `OAUTH_ISSUER`), or `none` (open).                    |
| `requiredScopes`    | OAuth scope gate. `NULL` inherits `OAUTH_DEFAULT_SCOPES`, `[]` means any authenticated caller. |
| `externallyManaged` | Lifecycle hint (a paired/provisioned row). Not an authz gate.                                  |

Only `api_key`-mode endpoints are governed by grants. `oauth` and `none`
endpoints carry their own caller identity (or none) and ignore the `api_key`
tables entirely.

## Access grant (`api_key`)

A first-class bearer credential. Resolution is two-stage: an indexed
`tokenLookupPrefix` equality probe (first 12 chars of cleartext), then an
argon2 verify of the surviving candidate against `tokenHash`. Revocation is soft
(`revokedAt`) so audit history stays attached. Rotation overwrites the hash
atomically.

A grant narrows access on **independent** axes, all intersected at
request-build time:

| Axis           | Columns / tables                               | Meaning                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Surfaces**   | `surfaces` (jsonb)                             | Where the bearer is valid (table above).                                                                                                                                                                                                                                                                                                                                                               |
| **Collection** | `api_key_collection`                           | Rows present ⇒ retrieval is clamped to exactly these collections. **Absent ⇒ unrestricted.**                                                                                                                                                                                                                                                                                                           |
| **Capability** | `capabilityScope` (jsonb)                      | The tool bundles (`knowledge`, `file_workbench`, …) the grant exercises. `null` ⇒ all implicit bundles. Some bundles depend on others (ANY-OF, declared in `CAPABILITY_REQUIRES`): `introspection` needs at least one retrieval bundle on the same grant. Enforced at write time (validation), in the wizard (dependents disabled until a prerequisite is checked), and at request time as a backstop. |
| **End-user**   | inline policy columns + `api_key_user_binding` | Which human behind the integration calls, and what they see. See below.                                                                                                                                                                                                                                                                                                                                |

A grant carries **no configuration** — every axis only narrows access. Model
selection is a property of the surface that runs the tools: MCP servers pin
models in their template parameters, and completion endpoints carry their own
chat / tool / transcription model columns (see
[Completion endpoints](completion-endpoints.md)). A grant answers _who may
reach what_; an endpoint answers _what runs there_.

**Provisioning a grant to an integration target.** A grant can be bound outward
to a downstream client as that client's bearer: an OpenWebUI model preset today
(`grant_target_binding`, 1:1), an Eneo space as the seam. The grant stays the
"who reaches what"; provisioning just installs its (rotated) bearer on the target
and binds only the endpoints the grant reaches. The grant scope and the
downstream's own sharing are orthogonal: when Ladan **creates** an OpenWebUI
model it can scope the preset's `access_control` to specific OpenWebUI groups, but
that decides only **which users** may chat with the assistant — the grant alone
decides **what knowledge** it can reach. This is how Ladan acts as the
front of house — knowledge created here, provisioned out per space. See
[Integrations](integrations.md#integration-pattern-ladan-is-the-front-of-house)
and [OpenWebUI](openwebui.md#provisioning-a-single-grant-to-a-model).

### Explicit-only capabilities (the control planes)

`management` and `openwebui_admin` gate the privileged control planes (the
`management_op` / `openwebui_op` tool kinds). They are **explicit-only**: a
`null` capability scope covers every implicit retrieval bundle but NEVER these.
An unscoped grant searches knowledge everywhere yet does not administer the
deployment. The gate enforces twice: disallowed tools never register (so
`tools/list` and `tools/call` reject automatically), and the builders re-check
the actor's capabilities via `authzFromActor(actor, { requireCapability })` as
defense-in-depth. Attenuation follows: a grant mints a child carrying an
explicit-only capability only when its own array literally contains it.

Two metadata columns drive the `/api-keys` list, never authz:

- `origin`: who minted the grant (`manual`, `eneo`, `openwebui`,
  `completion-endpoint`, `config`). Backs the origin facet.
- `groupLabel`: the parent object the grant belongs to (an Eneo assistant, an
  OpenWebUI connection, a chat endpoint). `null` ⇒ "Ungrouped". The primary
  collapsible-group axis.

## End-user plane (subject)

A grant is the integration credential. These columns enforce **which human**
behind it uses it. Claim-based: the end-user need not exist as a Ladan row.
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
| `unmappedUserAccess`                       | `none` (default) or `ceiling`: what an end-user matching no binding gets.             |

### ABAC bindings (`api_key_user_binding`)

One shared grant gives different users different collections. A binding maps
an end-user `role` or `group` claim value to a collection **`tagKey`**. At
request time the subject's roles ∪ groups select the matching bindings. The
union of their `tagKey`s resolves through `resource_tag`
(`resourceType='collection'`) to a collection set that is **intersected** with
the grant's own ceiling. Bindings are pure narrowing. They never widen a grant
past its `api_key_collection` ceiling. Absent ⇒ ABAC inactive (every authorized
end-user sees the full ceiling).

A binding is the right tool only when audiences differ by collection subset
within one shared grant. When they differ by capability, surface, endpoint, or
need additive access, mint a separate grant instead. See
[End-user authentication and access policy](end-user-auth.md) ("Bindings vs. a
separate grant").

## Tags (`resource_tag`)

A polymorphic tag table keyed by `(resourceType, resourceId)` with no FK, so one
table tags collections, sources, MCP servers, and grants alike. Two roles in the
access model:

- `resourceType='collection'`: the **target** of ABAC bindings (`tagKey` above).
  Tag collections by purpose (`hr`, `public`), then bind end-user roles to those
  tags.
- `resourceType='api_key'`: freeform **grant** tags, independent of the
  single-valued `groupLabel`.
- `dept:*` collection tags double as **operator domains** (see below). The same
  tag vocabulary drives both end-user ABAC and operator-plane scoping.

`kind` is `system` (set by a minting path) or `user` (operator-applied).

## Operator domains (`scoped_editor` + `user_domain`)

The roles above (`admin` / `editor` / `viewer`) are deployment-global: an
`editor` administers every collection. `scoped_editor` is a fourth role that
confines an operator's **administrative** authority to a set of domains — a
department blast-radius boundary for a fat-fingered or compromised operator
account. This is least-privilege administration within one org, **not**
multi-tenancy (no per-org data isolation); the single-tenant posture is intact.

- A **domain** is a `dept:*` collection tag (e.g. `dept:hr`). Tag a collection
  into a domain on its page; the same tag a grant's ABAC binding can target.
- `user_domain (user_id, domain_key)` lists the domains an operator owns. A
  `scoped_editor` with zero rows sees and touches nothing (fail closed).
- The scope, resolved DB-fresh per request
  (`src/lib/auth/domain-scope.ts`, `resolveDomainScope`), has two id sets:
  - **readable** = own domains ∪ **shared** (collections with no `dept:*` tag).
    Shared org-wide knowledge stays visible to everyone.
  - **writable** = own domains only. A scoped editor _reads_ shared knowledge
    but cannot _mutate_ it — only admins edit shared collections.
- Enforcement is deny-by-default on two layers: the data layer filters every
  collection/source list + load by the readable set (`collectionScopeFilter`,
  required `scope` params on the `src/lib/providers/**` and
  `src/lib/data-sources/**` list/load helpers), and the command layer guards
  every mutation with `AuthzContext.requireOn(action, subject, collectionIds)`
  (writable set). Because the web action and the MCP op call the same command,
  one guard covers both.
- Creating a collection as a scoped operator requires picking one of your own
  domains (`CollectionCreate.domainKey`); the collection is auto-tagged so you
  can see and edit it.

**Limitation (by design).** Containment holds for the `scoped_editor` tier only.
`admin` is unconditionally unscoped (`manage all`) and an unscoped admin always
exists for break-glass. A management-capability MCP grant is admin-equivalent
and unscoped (minting one is admin-only). Source: `src/lib/auth/domain-scope.ts`,
`src/lib/auth/authz-context.ts`, `src/lib/auth/rbac.ts`.

## Collection (`collection`)

The knowledge universe. Bound to exactly one active `embedding_model_id` (the
model its vectors live in). Notable columns:

- `pairedMcpServerId`: the knowledge endpoint minted with the collection.
  Deleting the collection deletes the endpoint, deleting the endpoint nulls
  the pointer.

- `externallyManaged`: provisioned by an upstream integration. The operator
  still edits/deletes, but the UI collapses these rows into an accordion.
- `audienceDescription` + `exampleQuestions`: operator-authored, **end-user
  facing** metadata in the org's language ("what this knowledge space helps
  with" + "try asking" suggestions). Edited on the collection page, settable at
  create time, and relayed verbatim to chat users by the always-on
  `what_i_can_help_with` tool and the grant's launch kit
  (see [MCP servers](mcp-servers.md)). Null ⇒ those surfaces fall back to the
  name + derived stats. The collection page's ✨ **Suggest** button drafts both
  fields with the deployment helper model from the collection's sources and a
  sample of document titles (in the org's language); the operator reviews and
  saves. Source: `src/lib/ai-helpers/audience-metadata.ts`.

The embedding-storage tiers behind a collection (`ce_*` tables, the reconcile
worker, model migrations) are a retrieval-internals concern documented in
[Architecture](architecture.md), not part of the access model.

## Every consumption path goes through a grant

| Path                                       | Credential                                | Scope                                                                                              |
| ------------------------------------------ | ----------------------------------------- | -------------------------------------------------------------------------------------------------- |
| MCP wire (`/mcp/{slug}`)                   | mcp-surface grant bearer                  | the grant's ceiling (collections × capabilities × end-user)                                        |
| REST tool projection (`/mcp/{slug}/tools`) | the same bearer                           | the same ceiling                                                                                   |
| Upload staging + push sources              | rest-surface grant bearer                 | `api_key_data_source` rows (absent ⇒ all sources)                                                  |
| Published chat (`/api/public-chat/{slug}`) | none on the wire (session token + limits) | the endpoint's own chat-surface grant ceiling, see [Completion endpoints](completion-endpoints.md) |

## How a request resolves

For an `api_key`-mode `/mcp/{slug}` call:

1. **Authenticate** the bearer → an `api_key` row (prefix probe + argon2).
2. **Surface check**: the grant's `surfaces` must include `mcp`. Otherwise
   403 `insufficient_scope`. There is no per-endpoint access list.
3. **Resolve the tool surface** for the endpoint (the template's materialized
   tools over its parameter collections).
4. **Narrow** by the grant's `capabilityScope` (bundles, with explicit-only
   capabilities requiring literal membership) and `api_key_collection`
   (collections). A tool clamped to zero collections is dropped.
5. **End-user gate**: if the grant trusts/requires a subject, resolve identity,
   enforce assurance/email/IP/tenant rules, then apply `api_key_user_binding`
   ABAC to further intersect the collection set.
6. **Exposure**: present the surviving tools per the endpoint URL's
   `?tools=` param (`flat`/`discovery`/`code`, the client's connect-time
   choice, see [MCP servers](./mcp-servers.md)).

Each axis only ever **removes** access. A grant never reaches a collection
outside its ceiling, and a binding never widens past it.

Source: `src/lib/db/schema.ts` (`mcp_server`, `api_key`, `collection`,
`resource_tag`, and the `api_key_*` join tables), `src/lib/auth/surfaces.ts`,
`src/lib/auth/api-keys.ts` (resolution),
`src/lib/mcp/tools/capabilities.ts` (capability policy),
`src/lib/mcp/mcp-servers.ts` (`resolveMcpServerForRequest`).
