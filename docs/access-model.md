# Access model (grants, endpoints, collections)

This doc draws the access entities together: the rows behind **Endpoints**,
grants, **Collections**, and the tags and end-user bindings that
narrow them. It is the reference companion to the prose in
[MCP servers](mcp-servers.md) (the mental model) and
[End-user authentication and access policy](end-user-auth.md) (the human plane).

In the operator UI a grant is presented as **Access** ("åtkomst" in the
Swedish UI): the named unit that carries knowledge to one AI tool. The domain
term in code and docs stays `grant`/`api_key` — same convention as
collection/kunskapsyta.

A grant carries a derived state shared by every chain surface (the overview
strip, the collection page's chip, the sidebar dot): **waiting for a tool** (no
integration binding), **active** (provisioned with a matching fingerprint), or
**out of sync** (the grant changed since the last push). A collection that no
grant reaches shows **no access**. Derivation lives in `src/lib/chain/`.

With zero grants, the Access page replaces its master–detail console with a
first-grant explainer: what a grant is, a space → access → tool
diagram, the grant dialog, and the collections still waiting for one. The
same dialog is reachable from the collection page's chain strip and the
overview strip, so there is one grant-creation flow in the system.

## The three objects

| Object         | Table        | UI surface                     | Owns                                                                                   |
| -------------- | ------------ | ------------------------------ | -------------------------------------------------------------------------------------- |
| **Endpoint**   | `mcp_server` | _Operations → Endpoints_       | The `/mcp/{slug}` URL, auth mode, template/embedding model, model bindings. Transport. |
| **Grant**      | `api_key`    | _Access → Access_              | A bearer credential and its scope (surfaces, collections, capabilities, end-users).    |
| **Collection** | `collection` | _Knowledge → Knowledge spaces_ | A knowledge universe bound to one embedding model. The thing search reaches.           |

One sentence each:

- An **Endpoint** is pure transport: a mount point with an auth mode. It
  carries **no per-grant access decisions**. Configured endpoints appear
  by themselves at collection creation. You create one by hand only for a new
  collection grouping, auth mode, or template surface.
- A **grant** is THE access object and the day-to-day per-integration row. One
  grant maps 1:1 to one AI client (an assistant, an OpenWebUI connection, an
  agent). Everything about "who reaches what" lives here.
- A **Collection** is referenced by endpoints explicitly: its slug sits in
  their template `parameterValues`.

The fan-out from `api_key`:

```
api_key (a grant)
  ├─ surfaces (jsonb)                                  WHERE the bearer is valid: mcp / rest
  ├─ collectionsUnrestricted (bool) + api_key_collection ─▶ collection   the collection ceiling
  ├─ capabilityScope (jsonb)                           tool bundles, inline
  ├─ api_key_user_binding ───▶ resource_tag ─▶ collection   ABAC: verified role/group claim → tagKey
  ├─ unmappedUserAccess                                what an unmapped verified user gets (none/ceiling)
  └─ resource_tag (resourceType='api_key')             freeform grant tags, separate from groupLabel

mcp_server (Endpoint)
  ├─ parameterValues.collections ─▶ collection slugs (explicit, per template)
  └─ grantId ─▶ api_key                                oauth mode: backing grant whose ceiling + bindings narrow per verified JWT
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

A bearer presented outside its surfaces gets `insufficient_scope` (403).

## Endpoint (`mcp_server`)

A separately-addressable MCP endpoint at `/mcp/{slug}`. Every endpoint is
template-backed:

- **`template`** is driven by `templateId` + `parameterValues` (the
  `management` control plane, `file-workbench`, `feeds`, …).

Configured endpoints are hand-made and are no longer what a grant normally
reaches: a published service channel serves its own derived endpoint at
`/mcp/runtime/{channelRef}`. See [Runtime endpoints](runtime-endpoint.md).

Freeform endpoints (per-row tool tables) no longer exist. A check constraint
(`mcp_server_template_requires_template_id`) enforces the shape.

Key columns:

| Column              | Meaning                                                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `authMode`          | `api_key` (bearer), `oauth` (JWT against `OAUTH_ISSUER`), or `none` (open).                                                    |
| `requiredScopes`    | OAuth scope gate. `NULL` inherits `OAUTH_DEFAULT_SCOPES`, `[]` means any authenticated caller.                                 |
| `grantId`           | `oauth` mode only: backing grant whose collection ceiling + ABAC bindings narrow per verified JWT identity. `NULL` ⇒ unscoped. |
| `externallyManaged` | Lifecycle hint (an integration-provisioned row). Not an authz gate.                                                            |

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

| Axis           | Columns / tables                                  | Meaning                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Surfaces**   | `surfaces` (jsonb)                                | Where the bearer is valid (table above).                                                                                                                                                                                                                                                                                                                                                               |
| **Collection** | `collections_unrestricted` + `api_key_collection` | Tri-state. `collections_unrestricted = true` ⇒ every collection, now and future. Otherwise the ceiling IS the `api_key_collection` rows, **including zero rows**, which clamps retrieval to nothing. See below.                                                                                                                                                                                        |
| **Capability** | `capabilityScope` (jsonb)                         | The tool bundles (`knowledge`, `file_workbench`, …) the grant exercises. `null` ⇒ all implicit bundles. Some bundles depend on others (ANY-OF, declared in `CAPABILITY_REQUIRES`): `introspection` needs at least one retrieval bundle on the same grant. Enforced at write time (validation), in the wizard (dependents disabled until a prerequisite is checked), and at request time as a backstop. |
| **End-user**   | `api_key_user_binding` + `unmappedUserAccess`     | Which collections the verified human behind the integration sees, via ABAC bindings on an `oauth`-mode endpoint's backing grant. See below.                                                                                                                                                                                                                                                            |

### The collection ceiling is tri-state

Zero `api_key_collection` rows is ambiguous on its own: it is both how an
unrestricted grant looks and how a grant that reaches nothing looks. The boolean
`api_key.collections_unrestricted` settles it.

| Flag    | Rows | Ceiling                                              | Who mints it                                                                       |
| ------- | ---- | ---------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `true`  | none | Every collection, now and future                     | An operator who leaves the collection picker empty                                 |
| `false` | none | **Nothing.** No collection-bearing tool materializes | A service published with no durable knowledge (an ephemeral file-analysis service) |
| `false` | some | Exactly those collections                            | Every scoped grant                                                                 |

The distinction is load-bearing. A collection-less service must not mint a grant
that silently reaches the whole deployment, so its publish path passes an empty
array deliberately. The operator UI's scope editor has no way to express the
empty ceiling: clearing the picker means "every collection", and maps to `true`.

`resolveGrantConnections` reads the same tri-state. Unrestricted resolves to
every authenticated data endpoint, an empty ceiling to none of them (only the
capability-axis system endpoints remain).

### The tag slice (avgränsning)

The knowledge axis has an optional second dimension: `api_key.knowledge_tags`,
an ANY-of set of controlled-vocabulary tag keys ([tagging](tagging.md)). `NULL`
(the default) means no slice; a non-empty array limits the grant's retrieval to
content carrying one of the keys, matched on the document or its owning source.
Reach = collections ∩ tag slice. Every tag-capable retrieval tool built for the
grant — on the runtime endpoint and on configured endpoints alike — gets the
slice stamped as its `tags` ceiling, and a caller's `filters.tags` can only
narrow within it. An empty array normalizes to `NULL` at the write path: "reach
nothing" is expressed on the collection axis, never here.

This is the one-corpus-many-services mechanism: two service channels over the
same kunskapsyta, one sliced to `bygglov`, one to `avfall`, with no collection
split and no content duplication. The access editor's "Avgränsa innehåll"
picker shows a live document-match count and warns on a zero-match slice.

On a **service-owned** grant the slice is service policy, declared once on the
service (`service.knowledge_tags`, edited in the builder's knowledge step or
the service page's Kunskap section) and propagated to every channel grant at
publish and on every save — see [services.md](services.md). The grant-level
picker applies to standalone grants only.

A grant carries **no configuration** — every axis only narrows access. Model
selection is a property of the surface that runs the tools: MCP servers pin
models in their template parameters, and a service channel's runtime endpoint
takes the deployment defaults (see [Runtime endpoint](runtime-endpoint.md)). A
grant answers _who may reach what_; the surface answers _what runs there_.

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

**Duplicating a grant.** A grant is 1:1 with its provisioning and holds a single
token, so onboarding a second destination or teammate by **rotating** the token
would break every existing holder. Instead, **duplicate** the grant (Settings tab,
or the `duplicate_grant` management op): it clones the config — surfaces,
collections, capabilities, end-user bindings, push-source ceiling, group and tags —
into a new grant with its **own fresh token**, born unprovisioned and linked to the
source (`api_key.derived_from_api_key_id`) for "copied from / N copies"
transparency. Rotation invalidates a token; duplication mints a parallel one and
leaves the source untouched. Source: [`src/lib/commands/api-keys.ts`](../src/lib/commands/api-keys.ts).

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

- `origin`: who minted the grant (`manual`, `eneo`, `openwebui`, `service`).
  Backs the origin facet.
- `groupLabel`: the parent object the grant belongs to (an Eneo assistant, an
  OpenWebUI connection). `null` ⇒ "Ungrouped". The primary collapsible-group
  axis.

## End-user plane (subject)

The only end-user identity Ladan honours is a **verified OAuth2 JWT** on an
`oauth`-mode endpoint. There is no header-forwarded "asserted" tier and no
per-grant email/IP/tenant admission policy. Claim-based: the end-user need not
exist as a Ladan row. Full treatment in
[End-user authentication and access policy](end-user-auth.md).

| Column / link          | Meaning                                                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------ |
| `mcp_server.grantId`   | The backing grant on an `oauth`-mode endpoint. `NULL` ⇒ unscoped (every verified caller reaches the corpus). |
| `api_key_user_binding` | Role/group claim → collection `tagKey` mappings on that grant (below).                                       |
| `unmappedUserAccess`   | `none` (default) or `ceiling`: what a verified user matching no binding gets.                                |

### ABAC bindings (`api_key_user_binding`)

One shared endpoint gives different verified users different collections. A
binding maps an end-user `role` or `group` claim value to a collection
**`tagKey`**. At request time the verified JWT's roles ∪ groups select the
matching bindings. The union of their `tagKey`s resolves through `resource_tag`
(`resourceType='collection'`) to a collection set that is **intersected** with
the backing grant's own ceiling. Bindings are pure narrowing. They never widen a
grant past its `api_key_collection` ceiling. Absent ⇒ ABAC inactive (every
verified caller sees the full ceiling).

A binding is the right tool only when audiences differ by collection subset
within one shared endpoint. When they differ by capability, surface, endpoint, or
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

`kind` is `system` (set by a minting path) or `user` (operator-applied).

## Operator roles

The operator plane is a flat, deployment-global RBAC: `admin` / `editor` /
`viewer` (`src/lib/auth/rbac.ts`). `admin` manages everything; `editor` has full
CRUD on collections + sources plus read observability; `viewer` is read-only.
There is no per-collection or per-department scoping of operators — the
single-tenant posture treats the operator as the org admin. Source:
`src/lib/auth/rbac.ts`, `src/lib/auth/authz-context.ts`.

## Collection (`collection`)

The knowledge universe. Bound to exactly one active `embedding_model_id` (the
model its vectors live in). Notable columns:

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

| Path                                       | Credential                | Scope                                                       |
| ------------------------------------------ | ------------------------- | ----------------------------------------------------------- |
| MCP wire (`/mcp/{slug}`)                   | mcp-surface grant bearer  | the grant's ceiling (collections × capabilities × end-user) |
| REST tool projection (`/mcp/{slug}/tools`) | the same bearer           | the same ceiling                                            |
| Upload staging + push sources              | rest-surface grant bearer | `api_key_data_source` rows (absent ⇒ all sources)           |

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
5. **End-user gate** (`oauth`-mode endpoints only): if the endpoint has a backing
   grant, apply the verified JWT's role/group claims through
   `api_key_user_binding` ABAC to further intersect the collection set
   (`unmappedUserAccess` decides the unmapped case). `api_key`-mode calls carry no
   end-user, so this step is a no-op for them.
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
