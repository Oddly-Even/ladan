# Access model (grants, service channels, collections)

This doc draws the access entities together: the rows behind service
**channels**, grants, and **Collections**, and the tags and end-user bindings
that narrow them. It is the reference companion to the prose in
[Runtime endpoints](runtime-endpoint.md) (the wire behavior) and
[End-user authentication and access policy](end-user-auth.md) (the human plane).

In the operator UI a grant is **hidden enforcement**: a service mints and owns
one dedicated grant per published channel, and ordinary access administration
happens on the service. Operators inspect grants on the service page's
**Technical details** panel and on the access matrix at `/services/matrix`,
which shows **effective reach**: the collection ceiling plus every axis that
narrows it (tag slice, capability ceiling, ABAC bindings and the unmapped-user
policy), the channel's credential mode, and revoked / waiting / out-of-sync
state. Standalone grants are listed there as the exception they are. There are
no grant pages. The domain term in code
and docs stays `grant`/`api_key`, same convention as collection/kunskapsyta.

A grant carries a derived state shared by the chain surfaces (the collection
page's chip, the service map): **waiting for a tool** (no integration binding),
**active** (provisioned with a matching fingerprint), or **out of sync** (the
grant changed since the last push). A collection that no grant reaches shows
**no access**. Derivation lives in `src/lib/chain/`.

## The three objects

| Object              | Table             | UI surface                                            | Owns                                                                                  |
| ------------------- | ----------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------- |
| **Service channel** | `service_channel` | The service page's Channels section                   | The `/mcp/runtime/{channelRef}` URL, `credential_mode`, `required_scopes`. Transport. |
| **Grant**           | `api_key`         | Service page (Technical details) + `/services/matrix` | A bearer credential and its scope (surfaces, collections, capabilities, end-users).   |
| **Collection**      | `collection`      | _Knowledge → Knowledge spaces_                        | A knowledge universe bound to one embedding model. The thing search reaches.          |

One sentence each:

- A **service channel** is pure transport: a published service's derived MCP
  endpoint, bound to exactly one grant. It carries **no access decisions of
  its own**. You never create one by hand: publishing a service mints it.
- A **grant** is THE access object. One grant maps 1:1 to one AI client (an
  assistant, an OpenWebUI connection, an agent). Everything about "who reaches
  what" lives here. A service channel's grant is minted at publish with exactly
  the service's declared scope.
- A **Collection** attaches to services through `service_collection`, the
  service's authoritative knowledge policy (see [services.md](services.md)).

The fan-out from `api_key`:

```
api_key (a grant)
  ├─ surfaces (jsonb)                                  WHERE the bearer is valid: mcp / rest
  ├─ collectionsUnrestricted (bool) + api_key_collection ─▶ collection   the collection ceiling
  ├─ knowledge_tags (jsonb)                            the content-tag slice (avgränsning)
  ├─ capabilityScope (jsonb)                           tool bundles, inline
  ├─ api_key_user_binding ───▶ resource_tag ─▶ collection   ABAC: verified role/group claim → tagKey
  ├─ unmappedUserAccess                                what an unmapped verified user gets (none/ceiling)
  └─ resource_tag (resourceType='api_key')             freeform grant tags, separate from groupLabel

service_channel (a service's published channel)
  ├─ api_key_id ─▶ api_key      the ONE grant this channel serves (globally unique)
  ├─ credential_mode            api_key / enterprise_oauth / none
  ├─ required_scopes            enterprise_oauth scope gate (NULL inherits OAUTH_DEFAULT_SCOPES)
  └─ channel_ref                the opaque token in /mcp/runtime/{channelRef}
```

Every axis on the grant only ever **narrows**. The server axis is now real, and
it is a binding, not a widening: a runtime channel serves exactly one grant,
and the presented bearer must BE that grant. Any other valid grant is rejected
with the same `invalid_token` a garbage token gets, so the endpoint never
reveals which grants exist. Only the system mounts (`/mcp/management`,
`/mcp/grounding`) accept any mcp-surface bearer, and what the caller sees there
is its own capability ceiling.

## Surfaces (`api_key.surfaces`)

Where the grant's bearer is valid. A set, not an enum (a grant serves MCP and
REST at once when both are checked).

| Surface | Gates                                                                                                                                       |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `mcp`   | The grant's channel at `/mcp/runtime/{channelRef}` (Streamable HTTP) and its REST/OpenAPI projection, plus the `/mcp/{slug}` system mounts. |
| `rest`  | The REST data plane: upload staging (`/api/uploads`) and push data sources (`/api/sources/{id}/documents`).                                 |

A bearer presented outside its surfaces gets `insufficient_scope` (403).

## Service channel (`service_channel`)

A published service's derived endpoint at `/mcp/runtime/{channelRef}`. There is
no endpoint row to configure: the tool surface derives at request time from the
channel's grant (see [Runtime endpoints](runtime-endpoint.md)). Key columns:

| Column            | Meaning                                                                                                                      |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `api_key_id`      | The channel's grant, globally unique across channels. The bearer in `api_key` mode, the ceiling's source in every mode.      |
| `credential_mode` | `api_key` (the grant's bearer), `enterprise_oauth` (per-user tokens from Ladan's embedded AS), or `none` (anonymous public). |
| `required_scopes` | `enterprise_oauth` scope gate. `NULL` inherits `OAUTH_DEFAULT_SCOPES`, `[]` means any valid token.                           |
| `channel_ref`     | Opaque URL token. Not the row's uuid, so the URL leaks no internal identifier.                                               |

Only `api_key` channels are driven by the grant's own bearer. An
`enterprise_oauth` channel authenticates the verified end-user and uses the
grant purely as the ceiling. A `none` channel ignores presented bearers
entirely, and its grant is the enforcement row whose revocation is the kill
switch.

The `/mcp/{slug}` family serves only the code-registered **system mounts**:
`management` and `grounding` (`src/lib/mcp/system-mounts.ts`). No `mcp_server`
table exists.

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
| **End-user**   | `api_key_user_binding` + `unmappedUserAccess`     | Which collections the verified human behind the integration sees, via ABAC bindings on an `enterprise_oauth` channel's grant. See below.                                                                                                                                                                                                                                                               |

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
array deliberately. The scope editor has no way to express the empty ceiling:
clearing the picker means "every collection", and maps to `true`.

### The tag slice (avgränsning)

The knowledge axis has an optional second dimension: `api_key.knowledge_tags`,
an ANY-of set of controlled-vocabulary tag keys ([tagging](tagging.md)). `NULL`
(the default) means no slice. A non-empty array limits the grant's retrieval to
content carrying one of the keys, matched on the document or its owning source.
Reach = collections ∩ tag slice. Every tag-capable retrieval tool built for the
grant gets the slice stamped as its `tags` ceiling, and a caller's
`filters.tags` only narrows within it. An empty array normalizes to `NULL` at
the write path: "reach nothing" is expressed on the collection axis, never here.

This is the one-corpus-many-services mechanism: two service channels over the
same kunskapsyta, one sliced to `bygglov`, one to `avfall`, with no collection
split and no content duplication. On a **service-owned** grant the slice is
service policy, declared once on the service (`service.knowledge_tags`, edited
in the builder's knowledge step or the service page's Kunskap section) and
propagated to every channel grant at publish and on every save. See
[services.md](services.md). The grant-level field applies to standalone grants
only.

A grant carries **no configuration**. Every axis only narrows access. Model
selection is not a grant or channel property at all: the tools a channel serves
run on its **service's** runtime policy, which resolves to the deployment
defaults unless the service overrides them (see
[Runtime policy](services.md#runtime-policy)). A grant answers _who may reach
what_. The service's policy answers _what runs there_.

**Provisioning a grant to an integration target.** A grant can be bound outward
to a downstream client as that client's bearer: an OpenWebUI model preset today
(`grant_target_binding`, 1:1), an Eneo space as the seam. The grant stays the
"who reaches what". Provisioning installs its (rotated) bearer on the target and
points the target at the channel's runtime URL. The grant scope and the
downstream's own sharing are orthogonal: when Ladan **creates** an OpenWebUI
model it scopes the preset's `access_control` to specific OpenWebUI groups, but
that decides only **which users** may chat with the assistant. The grant alone
decides **what knowledge** it reaches. See
[Integrations](integrations.md#integration-pattern-ladan-is-the-front-of-house)
and [OpenWebUI](openwebui.md#provisioning-a-single-grant-to-a-model).

**Duplicating a grant.** A grant is 1:1 with its provisioning and holds a single
token, so onboarding a second destination by **rotating** the token would break
every existing holder. Instead, **duplicate** the grant (the `duplicate_grant`
management op): it clones the config (surfaces, collections, capabilities,
end-user bindings, push-source ceiling, group and tags) into a new grant with
its **own fresh token**, born unprovisioned, standalone (outside any service),
and linked to the source (`api_key.derived_from_api_key_id`). Rotation
invalidates a token. Duplication mints a parallel one and leaves the source
untouched. Source: [`src/lib/commands/api-keys.ts`](../src/lib/commands/api-keys.ts).

### Capability bundles (the authoritative list)

A bundle is all-or-nothing: granting `file_workbench` grants the whole
intake→qa→summarize cluster. The bundles, defined in
`src/lib/mcp/tools/capabilities.ts`:

- `knowledge`: `search_knowledge`, `browse_documents`, `get_document`,
  `expand_context`, `list_recent_changes`.
- `deep_retrieve`: `deep_retrieve` · `overview`: `overview` ·
  `deep_research`: `deep_research`.
- `introspection`: `get_lineage`, `estimate_cost`. Depends (ANY-OF, via
  `CAPABILITY_REQUIRES`) on at least one of the four retrieval bundles above:
  its meta-tools trace and price retrieval, so a grant with no retrieval bundle
  would get tools that never do useful work.
- `tabular`: `list_datasets`, `inspect_dataset`, `query_dataset`,
  `assert_dataset`. DuckDB over csv/xlsx files that live IN collections. Its
  own bundle: `file_workbench` would drag in session intake (a different trust
  surface).
- `file_workbench`: the ephemeral session-file cluster. Intake and plumbing
  (`ingest_urls`, `list_files`, `delete_file`), analysis (`qa`, `summarize`),
  and the session table tools (`inspect_table`, `query_table`,
  `assert_table`). Granting it grants upload.
- `audio`: `transcribe`, `get_transcript`, `transcription_status`,
  `audio_metadata`, plus the session-file plumbing and the `qa`/`summarize`
  pair it shares with `file_workbench`, so an audio-only grant is
  self-sufficient (ingest → transcribe → get_transcript → qa over the
  transcript). Split out of `file_workbench` because `transcribe` starts a
  per-minute billed provider call: granting "files" must not silently grant
  metered speech-to-text. Shared kinds are ANY-OF: a grant holding both bundles
  sees one ingest tool, not two. The session table tools stay
  `file_workbench`-only.
- `ingest`: durable collection-scoped ingest (`ingest_documents`), distinct
  from the ephemeral `file_workbench` intake.
- `feeds`: `search_feeds` · `eservices`: `search_eservices`.
- `dataportal`: `search_dataportal`, `get_dataportal_dataset`,
  `find_dataportal_organisations`. Live lookups against Sveriges dataportal's
  public registry, no corpus needed.
- `management` and `openwebui_admin` are **explicit-only**: a grant reaches the
  `management_op` / `openwebui_op` control planes only when its capability
  array literally lists them. An unscoped grant never gets them.
- `grounding` (`get_chat_grounding`), `ask_user`, and `describe_scope`
  (`what_i_can_help_with`) are always-on (ungated). The self-description only
  covers collections the grant already reaches, and every grant should be able
  to answer "what can you help with?".

Both axes are enforced once, at the per-request server build
(`createMcpServerInstance`), so the MCP wire **and** the OpenAPI projection
inherit them: disallowed tools are never registered, so `tools/list`,
`tools/call`, and the REST surface all reject them automatically.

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

Two metadata columns drive presentation (the matrix, service surfaces), never
authz:

- `origin`: who minted the grant (`manual`, `eneo`, `openwebui`, `service`).
- `groupLabel`: the parent object the grant belongs to (a service, an Eneo
  assistant, an OpenWebUI connection). `null` ⇒ "Ungrouped".

## End-user plane (subject)

The only end-user identity Ladan honours is a **verified OAuth2 JWT** on an
`enterprise_oauth` channel, minted by Ladan's embedded authorization server.
There is no header-forwarded "asserted" tier and no per-grant email/IP/tenant
admission policy. Claim-based: the end-user need not exist as a Ladan row. Full
treatment in
[End-user authentication and access policy](end-user-auth.md).

| Column / link                | Meaning                                                                                               |
| ---------------------------- | ----------------------------------------------------------------------------------------------------- |
| `service_channel.api_key_id` | The grant behind an `enterprise_oauth` channel: the ceiling every verified caller is narrowed within. |
| `api_key_user_binding`       | Role/group claim → collection `tagKey` mappings on that grant (below).                                |
| `unmappedUserAccess`         | `none` (default) or `ceiling`: what a verified user matching no binding gets.                         |

### ABAC bindings (`api_key_user_binding`)

One shared channel gives different verified users different collections. A
binding maps an end-user `role` or `group` claim value to a collection
**`tagKey`**. At request time the verified JWT's roles ∪ groups select the
matching bindings. The union of their `tagKey`s resolves through `resource_tag`
(`resourceType='collection'`) to a collection set that is **intersected** with
the grant's own ceiling. Bindings are pure narrowing. They never widen a grant
past its `api_key_collection` ceiling. Absent ⇒ ABAC inactive (every verified
caller sees the full ceiling).

A binding is the right tool only when audiences differ by collection subset
within one shared channel. When they differ by capability, surface, or need
additive access, publish a separate service (its channel mints its own grant)
instead. See [End-user authentication and access policy](end-user-auth.md)
("Bindings vs. a separate grant").

## Tags (`resource_tag`)

A polymorphic tag table keyed by `(resourceType, resourceId)` with no FK, so one
table tags collections, crawl sources, data sources, grants, and services
alike. Two roles in the access model:

- `resourceType='collection'`: the **target** of ABAC bindings (`tagKey` above).
  Tag collections by purpose (`hr`, `public`), then bind end-user roles to those
  tags.
- `resourceType='api_key'`: freeform **grant** tags, independent of the
  single-valued `groupLabel`.

`kind` is `system` (set by a minting path) or `user` (operator-applied).

## Operator roles

The operator plane is a flat, deployment-global RBAC: `admin` / `editor` /
`viewer` (`src/lib/auth/rbac.ts`). `admin` manages everything. `editor` has full
CRUD on collections + sources plus read observability. `viewer` is read-only.
There is no per-collection or per-department scoping of operators. The
single-tenant posture treats the operator as the org admin. Source:
`src/lib/auth/rbac.ts`, `src/lib/auth/authz-context.ts`.

## Collection (`collection`)

The knowledge universe. Bound to exactly one active `embedding_model_id` (the
model its vectors live in). A collection cannot be deleted while any service
declares it as knowledge (`COLLECTION_SERVICE_ATTACHED`): detach it from the
service first. Notable columns:

- `externallyManaged`: provisioned by an upstream integration. The operator
  still edits/deletes, but the UI collapses these rows into an accordion.
- `audienceDescription` + `exampleQuestions`: operator-authored, **end-user
  facing** metadata in the org's language ("what this knowledge space helps
  with" + "try asking" suggestions). Edited on the collection page, settable at
  create time, and relayed verbatim to chat users by the always-on
  `what_i_can_help_with` tool. Null ⇒ those surfaces fall back to the name +
  derived stats. The collection page's ✨ **Suggest** button drafts both fields
  with the deployment helper model from the collection's sources and a sample
  of document titles (in the org's language). The operator reviews and saves.
  Source: `src/lib/ai-helpers/audience-metadata.ts`.

The embedding-storage tiers behind a collection (`ce_*` tables, the reconcile
worker, model migrations) are a retrieval-internals concern documented in
[Architecture](architecture.md), not part of the access model.

## Every consumption path goes through a grant

| Path                                                | Credential                                                                                  | Scope                                                                      |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Runtime channel (`/mcp/runtime/{channelRef}`)       | the channel's own grant bearer, an AS-minted per-user token, or none, per `credential_mode` | the channel grant's ceiling (collections × tags × capabilities × end-user) |
| REST tool projection (`…/openapi.json`, `…/tools`)  | the same bearer (`api_key` and `none` channels only)                                        | the same ceiling                                                           |
| System mounts (`/mcp/management`, `/mcp/grounding`) | any mcp-surface grant bearer                                                                | the bearer's own capability ceiling (`management` explicit-only)           |
| Upload staging + push sources                       | rest-surface grant bearer                                                                   | `api_key_data_source` rows (absent ⇒ all sources)                          |

## How a request resolves

For a `/mcp/runtime/{channelRef}` call (`src/lib/runtime/resolve.ts`):

1. **Resolve the channel**: `channelRef` → `service_channel` → its grant. An
   unknown ref, a revoked grant, and an archived service all return the same
   `invalid_token` shape.
2. **Authenticate per `credential_mode`**:
   - `api_key`: resolve the bearer (prefix probe + argon2). The grant's
     `surfaces` must include `mcp`, and the resolved grant must BE
     `service_channel.api_key_id`. A valid bearer for any other grant gets the
     same `invalid_token` a garbage token gets.
   - `enterprise_oauth`: verify the AS-minted JWT. The channel URL is the
     audience, so a token issued for one channel cannot replay at another.
   - `none`: no credential. A presented bearer is ignored, never validated.
3. **Resolve the ceiling** from the channel's grant: collections ∩ tag slice,
   capabilities, then ABAC narrowing per the verified identity
   (`unmappedUserAccess` decides the unmapped and machine-to-machine cases).
4. **Derive the tools** over the ceiling, on the models the channel's service
   policy resolves. A tool clamped to zero collections is dropped, and so is one
   whose model the policy resolves away.
5. **Exposure**: present the surviving tools per the URL's `?tools=` param
   (`flat` default on channels, see
   [Runtime endpoints](runtime-endpoint.md#tool-exposure-tools)).

For a `/mcp/{slug}` mount call, resolution is simpler: any mcp-surface bearer
authenticates, and steps 3 to 5 run over that bearer's own ceiling (the
management mount defaults to discovery exposure with `list_collections` +
`list_services` pinned).

Each axis only ever **removes** access. A grant never reaches a collection
outside its ceiling, and a binding never widens past it.

Source: `src/lib/db/schema.ts` (`service_channel`, `api_key`, `collection`,
`resource_tag`, and the `api_key_*` join tables),
`src/lib/runtime/resolve.ts` (channel resolution), `src/lib/auth/surfaces.ts`,
`src/lib/auth/api-keys.ts` (bearer resolution),
`src/lib/mcp/tools/capabilities.ts` (capability policy),
`src/lib/mcp/system-mounts.ts` and `src/lib/mcp/mcp-servers.ts`
(system-mount resolution only).
