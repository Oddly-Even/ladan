# Knowledge services (kunskapstjänster)

A **knowledge service** is the operator-facing unit of responsibility in Ladan: an outcome such as “the Kolada assistant for analysts”. It is the primary object in the operator UI and brings the underlying control plane together without replacing it.

An operator manages five questions on the service:

1. **Purpose and audience** — why the service exists and who it serves.
2. **Knowledge** — the knowledge spaces it may answer from.
3. **Behavior** — the capability bundles it may expose.
4. **Channels** — where users can reach it.
5. **Quality** — whether the service is healthy, grounded, and useful.

Collections, sources, grants, and integrations remain reusable building blocks. The collection and source pages stay available for advanced administration and troubleshooting, but they are not the primary workflow. Grants are hidden enforcement, inspected on the service page and `/services/matrix`.

Source: `src/lib/services/**` (including `lifecycle.ts`, `migration.ts`, `document-stats.ts`, `query-stats.ts`, and `capability-groups.ts`), `src/lib/commands/services.ts`, `src/lib/schemas/service.ts`, and `src/app/[locale]/(app)/services/**`.

## The builder

Four steps: **Inputs**, **Behavior**, **Destination**, **Review**.

### Presets skip the steps that hold no decision

A service whose capabilities all work on what the caller sends in (`file_workbench`, `audio`, `dataportal`) has a fully determined tool surface: deployment-default models, no corpus, no per-endpoint knobs. For those, `/services/new` offers a preset. Picking one creates the draft with its capabilities and its Inputs answer already set, and opens the builder on **Destination**, the one genuine choice left.

| Preset              | Capabilities              | Needs registered                            |
| ------------------- | ------------------------- | ------------------------------------------- |
| File analysis       | `file_workbench`          | a default embedding model                   |
| Audio transcription | `file_workbench`, `audio` | a default embedding and transcription model |
| Open data           | `dataportal`              | nothing                                     |

A preset whose deployment models are missing is disabled on the card with the reason inline, so an operator learns it before building rather than at the publish gate.

Nothing is skipped that matters. The publish gates still run, the destination step still states who reaches the service, and the earlier steps stay navigable, so a preset can be edited rather than only accepted. A preset also does not merge several services into one: each still buys its own accountable credential (own bearer, audit trail, cost attribution, caps, independently revocable), its own destination, and its own purpose and audience feeding the generated steering prompt.

Presets are collection-less by construction, enforced by `assertPresetsAreConfigurationFree` and pinned in `tests/unit/service-presets.test.ts`. A preset over a corpus-reading capability would land the operator on Destination with no knowledge attached and no remaining step that asks for it.

The first step asks how content reaches the service and offers four choices: attached files, durable knowledge, datasets, external sources. Several may be on at once. Each choice toggles the capability group that opens that path, so the answer is durable in `capabilityScope`, not just in the draft. A knowledge space is created only when the operator picks durable knowledge or datasets. Creating one up front pre-decided the question this step exists to ask and left an empty, unused space behind on every service that turned out to analyse attached files instead.

There is no policy step. Runtime configuration (models, limits) is a deployment default, shown as a read-only row on Review. See `docs/runtime-endpoint.md`.

The step gate is `inputReady`: satisfied either by real knowledge content, or by a behavior that needs none.

## Input paths: what a service needs before it publishes

A service does not always need a knowledge space. What it needs depends on how content reaches it.

| Path              | Capabilities                                                                                                          | Needs a kunskapsyta                     |
| ----------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Durable knowledge | `knowledge`, `deep_retrieve`, `overview`, `deep_research`, `introspection`, `tabular`, `ingest`, `feeds`, `eservices` | Yes, at least one                       |
| Ephemeral files   | `file_workbench`, `audio`                                                                                             | No. The caller uploads into the session |
| External data     | `dataportal`                                                                                                          | No. The corpus lives outside Ladan      |

The publish gate asks one question: does the declared behavior read a durable corpus? If it does and no space is attached, publication fails with `NO_INPUT_PATH`. If it does not, the service publishes with zero spaces and its channel grant gets an **explicit empty ceiling** (see the tri-state in `docs/access-model.md`), which reaches no collection at all. That is what makes a spreadsheet-analysis service possible: upload, analyse, retain nothing.

Document checks (`NO_DOCUMENTS`, `NO_USABLE_DOCUMENTS`) apply only to declared durable knowledge. The lifecycle follows the same rule, so a live workbench-only service reads `ready` rather than sitting in `draft` waiting for documents that will never exist.

A second gate covers deployment models. A capability whose model is not registered would materialize no tools at all, so publication fails with `RUNTIME_PREREQ_MISSING` rather than shipping an empty endpoint:

- the synthesis ladder (`deep_retrieve`, `overview`, `deep_research`) needs a default completion model,
- `audio` needs a default transcription model,
- `file_workbench` and `audio` need a default embedding model (uploaded files are chunked and embedded on intake).

A completion model is not required for `file_workbench`. Without one the workbench still ingests, lists, deletes, and queries tables. It only loses `qa` and `summarize`.

Source: src/lib/services/input-paths.ts, src/lib/services/presets.ts, src/lib/commands/services.ts, src/lib/services/lifecycle.ts

## Domain model

Three tables define the aggregate:

- `service` — slug, name, optional purpose/audience/owner, lifecycle archive marker, the authoritative capability policy, persisted setup state, plus `origin` (`created` or `migrated`) and the migration review stamp (`migration_reviewed_at`/`_by`).
- `service_collection` — the authoritative knowledge policy.
- `service_channel` — one dedicated grant per channel, globally unique per grant, with an explicit mode:
  - `direct_mcp`
  - `managed_integration`

A managed channel also persists its **publication intent** as the generic `ProvisionGrantTarget`, separate operator-facing presentation metadata (integration, destination, and optional user-surface labels), and generic operation state (`publish`, `sync`, or `unpublish`). The intent is written before Ladan contacts the integration, so a failed or interrupted operation always leaves a visible, retryable channel.

Besides `direct_mcp` and `integration` destinations, a service can publish a **`public_mcp`** destination: an anonymous channel (`credential_mode: none`) whose runtime URL serves without any credential. Two gates protect it: the service may declare no session-intake capability (`file_workbench`, `audio`, `ingest`), and every attached knowledge space's high-water content sensitivity must be `public`. The capability gate runs in both directions and at the earliest point: the destination chooser disables the public option while a session-intake behavior is on (naming the behavior to switch off), the publish command refuses it, and once a public channel is live the Beteende switches for those behaviors stay locked (the update command refuses `PUBLIC_CHANNEL_CAPABILITY_LIVE`) until the channel is unpublished. The reveal is the URL alone — the channel's grant is an internal enforcement row whose bearer is never shown and never rotated; revoking it is the kill switch. See [runtime-endpoint.md](runtime-endpoint.md) for the wire behavior.

A direct-MCP channel can additionally enable **REST intake** (`set_service_channel_rest_intake`): the channel's bearer becomes valid on the push-ingestion REST surface ([push-ingestion.md](push-ingestion.md)), assigned to the push sources feeding the service's knowledge spaces (all of them, or an explicit subset). It requires the service to declare the `ingest` capability, and it is the sanctioned path for surface changes on a service-owned grant — the generic grant commands reject them. SSO and public channels are refused: their bearers are never distributed.

Channel intent is stored because it cannot safely be inferred from delivery state. A managed publication that has not completed is still a managed channel; it must not appear as direct MCP.

The live destination and sync state remain derived from `grant_target_binding` and the delivery-status resolver. The intent column is what SHOULD be provisioned; the binding is what IS.

## Authoritative policy

The service owns its knowledge and behavior policy:

- A channel grant must match the service’s collections exactly.
- A channel grant must match the service’s capability bundles exactly.
- Unrestricted grants cannot be attached to a service.
- Adding or removing knowledge updates every live service channel automatically.
- Changing service capabilities updates every live service channel automatically.
- The last knowledge space cannot be removed while a channel is active.

The knowledge declaration has an optional second dimension: a **content-tag
slice** (avgränsning, `service.knowledge_tags`) of controlled-vocabulary keys
([tagging](tagging.md)). When set, the service's retrieval reaches only content
carrying one of the keys (on the document or its owning source) — reach =
collections ∩ slice. The slice propagates like the collection set: the publish
path mints the channel grant with it, and every save re-stamps the live
channels (`syncServiceChannels` → `api_key.knowledge_tags`), where it becomes
the `tags` ceiling on every tag-capable retrieval tool (see
[rag-retrieval-modes.md](rag-retrieval-modes.md)). This is how one corpus
serves several differently-scoped services without splitting knowledge spaces.
The picker (in the builder's knowledge step and the service page's Kunskap
section) shows a live document-match count and warns on a zero-match slice.

This prevents the declaration from drifting away from what users can actually reach. Grant pages remain useful for inspection, rotation, and advanced access administration, but ordinary service policy is edited once on the service.

## Runtime policy

The service owns WHICH models and retrieval settings its channels run on, as distinct from WHAT they may reach (still the grant's ceiling). Stored in `service_runtime_policy`, one optional row per service: **no row means the deployment defaults**, which is the normal case.

Each model axis is three-state, because "off for this service" and "follow the default" are different intents a nullable model id cannot tell apart:

- **`inherit`**: follow the deployment default, including when it changes.
- **`disabled`**: the feature is off for this service. The tools needing that model are not emitted, even though a default exists.
- **`pinned`**: this exact model, regardless of the deployment default.

| Field                       | What it drives                                                       |
| --------------------------- | -------------------------------------------------------------------- |
| `completion`                | `deep_retrieve`, `overview`, `deep_research`, file `qa`/`summarize`  |
| `groundedness`              | scoring a synthesized answer against its sources                     |
| `rerank`                    | `search_knowledge` (precise), `deep_retrieve`, `overview`            |
| `transcription`             | speech-to-text; disabling it removes the audio tools                 |
| `authorityFloor`            | operator provenance floor, see [authority tiers](authority-tiers.md) |
| `noMix`                     | collapse a tier-spanning result set to its highest tier              |
| `groundednessSamplePercent` | share of answers scored (100 = every answer)                         |
| `resultUi`                  | interactive MCP Apps result UI (search-result cards, tabular grid)   |

Validation at write time: a pinned model must exist, be of the pinned kind, and be cleared to process the service's most sensitive declared content (the same Bell-LaPadula gate the rest of the console uses). A model a service pins cannot be deleted out from under it. The providers pages refuse and name the service count.

The authority floor attenuates in the OPPOSITE direction from every reach axis: a delegated caller may raise a floor it inherits, never lower or clear it. That check lives with the command that writes the floor, not with the reach ceiling.

Operators edit this in the service page's collapsed **Models and retrieval policy** section, or over MCP with `get_service_runtime_policy` / `set_service_runtime_policy` / `clear_service_runtime_policy`. A change takes effect on every live channel immediately. The four-step builder never asks. The Review step only reports whether anything was overridden.

Source: `src/lib/services/runtime-policy.ts`, `src/lib/runtime/policy.ts`, `src/lib/runtime/surface.ts`.

## Ownership enforcement

Service policy cannot be changed behind the service's back. When a grant is a service channel, the generic mutation paths reject it with a stable `GRANT_SERVICE_OWNED` error — equally for operator actions and management MCP calls (`set_api_key_scope`, `add_api_key_collections`, `rotate_api_key`, `revoke_api_key`, `delete_api_key`, `provision_grant_to_target`, `unprovision_grant_from_target`, `sync_grant_provisioning`). The service commands mutate through non-public cores instead; there is no bypass flag. Web adapters translate the error via the `Errors.services` catalog; MCP callers see the stable English message naming the owning service.

What stays available on a service-owned grant:

- The end-user (ABAC) plane through the dedicated `set_api_key_access_mapping` op / action — bindings and the unmapped-user fallback are advanced access administration, not service policy.
- Renaming, grouping, tags, and push-source assignments.
- Duplication — the copy is explicitly standalone, outside the service.

Credential rotation is mode-aware (`rotate_service_channel`): a direct MCP channel rotates the grant and returns the one-time bearer; a managed channel re-provisions the recorded destination so the provisioner rotates and installs the new bearer atomically; a completion-chat channel has no rotatable bearer and is rejected. A provisioned STANDALONE grant is also protected: raw rotation is rejected in favor of `sync_grant_provisioning`, which rotates and installs in one step.

Unpublish is mode-aware too: managed integrations tear down provisioning, revoke, and detach; direct MCP revokes and detaches.

Re-push (`retry_service_channel`) is the remedy for both a failed publication and a drifted channel. It re-provisions when a binding already exists and publishes when one does not, so the operator has one verb for "make the destination match the service". The service page offers it two ways on a managed channel: inline next to the row whenever the channel carries an operation error or reads **Out of sync**, and always from the row's ⋯ menu. It is idempotent, so it asks for no confirmation. A direct MCP channel is inbound-only and has nothing to push, so it gets rotate instead.

Destructive guards on shared infrastructure:

- A collection cannot be deleted while any service declares it as knowledge (`COLLECTION_SERVICE_ATTACHED`).
- An integration connection cannot be deleted while any grant binding remains on it (`CONNECTION_HAS_BINDINGS`); the error lists the affected services and standalone grants.

Source changes stay allowed, but their pages warn with the affected services first.

Source: `src/lib/services/ownership.ts`, `src/lib/services/errors.ts`, `src/lib/services/error-i18n.ts`, and the guards inside `src/lib/commands/{api-keys,provisioning,collections,eneo,openwebui}.ts`.

## Service relationships across the console

Every technical surface resolves its service context through two batched relation maps (`src/lib/services/relations.ts`): grant → owning service (via `service_channel`, 1:1) and collection → consuming services (via `service_collection`). Archived services stay visible with an archived treatment so technical objects never appear ownerless. Three shared treatments render them (`src/app/[locale]/(app)/_components/service-refs.tsx`):

- **Owned channel resources** (the grants a service mints) show a singular owner notice that replaces the scope/provision/delete editors.
- **Shared dependencies** (collections, sources, integrations) show "used by services" chips and an affected-services warning before disruptive changes.
- **Operational evidence** (sessions, insights, evaluations, costs, storage, flow, audit) attributes rows back to services and links into the service page's `#knowledge` / `#channels` / `#quality` sections.

Evidence pages share one filter convention: `?service=<slug>` on Sessions, Insights queries, and Costs. The cost table aggregates a service's channel grants under one summed row (channel details indented beneath), the CSV export carries service id/slug/name and channel/grant columns, and the service page links its trailing-30-day economy line to `/costs?service=<slug>`. Flöde adds a service lens (a selector above the four lanes — never a fifth lane) that highlights the service's sources, spaces, channel grants, and tools.

## Lifecycle safety

Lifecycle operations never hide live delivery:

- A service with an active channel cannot be archived.
- A service with any channel cannot be deleted.
- A channel cannot be detached while its grant is active.

The operator must revoke or unpublish delivery first. This makes retirement explicit and prevents a deleted or archived service declaration from leaving an invisible working credential behind.

## Lifecycle

`resolveServiceLifecycle` folds the declaration, the document pipeline, and the live control plane into five states:

- **Draft** (`draft`): the declaration has a hole. No knowledge, no channel, or no accepted documents. The builder resumes from its persisted exact step and destination draft.
- **Building** (`building`): not usable yet (zero indexed documents) but work is in flight: uploads indexing or a publication being provisioned.
- **Updating** (`updating`): usable and live, but new content is still indexing. Users are unaffected.
- **Ready** (`ready`): live exact-scope channel, at least one indexed document, no pending work, no failures, no drift, no revocation.
- **Attention** (`attention`): an operator must act. A failed publication, failed documents, scope mismatch, drift, a revoked credential, or an unreviewed migrated service.

The fold also returns pipeline progress (indexed/pending/failed document counts, publish-in-flight) that backs the "Publicerad · indexerar 3/10" header, and non-blocking recommendations. A missing audience is a recommendation and never blocks Ready.

The list page, detail header, dashboard, and the sidebar attention dot all read from this one vocabulary. The service overview turns each issue into a concrete next action, prioritized so the operator sees ONE recommended step.

## Service page structure

The service page leads with state, not building blocks:

- A readiness checklist replaces a raw issue list. Every readiness issue surfaces under exactly one checklist row (knowledge or channels), and a tinted card recommends the single next step: fix a blocking hole, fix the worst drift, set an audience, or test the service.
- **Behavior** is edited as three capability groups (Knowledge, Datasets, Tools) mapped over `capabilityScope`. Toggling a group writes the whole group through the update command, which re-syncs every live channel grant. Fine-grained capability selection stays in the edit dialog.
- **Channels** show their stored mode as a badge (Direct MCP, managed integration, completion chat) plus an explicit note that the channel follows the service policy. Per-row menus carry the channel verbs with visible guard reasons: direct MCP channels offer key rotation (the new key is revealed once, in the same show-once dialog as publish), and the destructive unpublish/detach actions sit below it.
- **Quality** shows three tiles: questions in the trailing 7 days, the grounded-answer share (queries with at least one source hit), and source health. The first two come from `query_signal` scoped to the service's channel grants and are empty when the query-tracking opt-in is off (fail-closed, same gate as the recorder).
- **Technical details** is a collapsed panel that consolidates the generated grants and each channel's runtime endpoint URL, with links to the underlying registries for troubleshooting.

The list page mirrors the same vocabulary: named fact rows (knowledge, channels, audience), a status pill, and one concrete footer action per state.

## The service command view (Översikt)

The start page (`/`) and `/services` read the same read model, `src/lib/services/command-view.ts`. One loader assembles every active service's overview plus the batched 7-day query stats. One pure projection groups them (attention, draft, building, updating, ready), sorts each group by name, and sorts ready services by trailing 7-day usage. `/services` renders the full registry in that order. Översikt renders three ledger sections: attention (never capped), ongoing, and live (both capped at four with a link onward). Every row carries exactly one action. Editors resume drafts in the builder and jump to an attention service's fix. Viewers always get the read-only service page. The morning brief renders below as the compact "Sedan sist" section, see [Morning brief](./morning-brief.md).

## The builder

The creation path is a full-page, resumable journey. `/services/new` collects a name plus optional purpose and audience (only the name gates the draft — a missing purpose surfaces later as a non-blocking checklist recommendation, like the audience); the moment the name is set the service persists as a draft and the journey continues under `/services/[slug]/setup`. Draft creation also provisions a dedicated knowledge space named after the service and marks it as the content default, so the Knowledge step never starts empty. This is best effort: when no default embedding model is configured the draft still lands without a space and the Knowledge step's create card is the recovery path. `service.setup_state` persists the exact step, generic publication target, presentation labels, and explicit advanced space-only choice. Reloading therefore restores the operator's exact place instead of deriving a later step merely because documents already exist.

The setup steps:

1. **Knowledge**: a dedicated, isolated knowledge space is created and attached by default (`provision_service_knowledge`); reusing an existing space is an Advanced choice. Documents upload in batches with a confirmed classification (default `Internal`); a sensitivity the space's embedding model may not process blocks the upload. Per-file states (queued, indexing, ready, failed with retry) stay live. Below the uploader, the full source palette is always visible: website crawl, curated documents, and push sources open their create dialogs directly against the service's space, open data links to the catalog with the space preselected and a way back, and an advisor recommends a type. Attached non-file sources are listed on the step (kind and name) with a manage link to the collection page.
2. **Behaviour**: the service starts with the minimum capabilities (`knowledge`). Temporary chat attachments are a separate group, off by default.
3. **Destination**: a chooser. Direct MCP access is always available and needs no integration: the service publishes as an inbound-only MCP channel with a dedicated key and its own derived endpoint at `/mcp/runtime/{channelRef}`, both shown once at publish. Every integration with a service adapter in the registry appears as an optional destination — with a connection the vendor fields render inline (Eneo: connection, space, assistant; OpenWebUI: connection plus a model preset, created from the service name or picked from existing ones), without one the card links to the integration hub instead of blocking the step. Each destination states who reaches the service (key holders for direct MCP, anyone on the internet for public MCP, destination membership for integrations) as plain copy. Publishing is the decision, so there is no separate confirmation to tick. The public option is disabled, with the reason inline, while the service has a session-intake behavior on. Eneo space-only publication is an explicit Advanced option and is described as having no end-user test surface.
4. **Review and publish**: one summary of knowledge, accepted/ready/processing/failed documents, configured sources, behaviour, classification, destination, and the actual access scope. Publishing requires at least one queued, processing, or ready document. A configured source becomes publishable only after it has created a queued or indexed document; an empty, paused, or failed source never bypasses the knowledge gate. Indexing may continue asynchronously and the journey finishes on the service page.

Missing prerequisites (no default embedding model, an unconfigured integration) surface as contextual guidance inside the affected step; the draft always survives the detour, and setup always completes via direct MCP even on a clean install with zero integrations. The creation CTA is never hidden.

## Publication

`publish_service_channel` takes a destination union (`direct_mcp`, `public_mcp`, or `integration` + target) and runs the orchestration in a fixed order. An Eneo target names its **surface**: a space with an optional assistant, or every user's [personal chat](./eneo.md#publish-a-service-to-eneos-personal-chat). Whether the chosen target already reaches a person is the adapter's call (`hasUserSurface`): an Eneo space without an assistant needs the explicit space-only override, the personal chat and an OpenWebUI model do not.

1. Decide how callers authenticate. There is no endpoint-reachability pre-flight: the channel's runtime URL exists the moment its row does, so nothing can be unreachable. The destination decides the channel's `credential_mode`: `public_mcp` publishes anonymously (`none`), an Eneo destination with `perUserSso: true` yields `enterprise_oauth` when the adapter declares that mode in its `endpointAuthModes`, and everything else takes the static bearer (`api_key`). The builder's Eneo card sets `perUserSso` from its SSO checkbox, shown when the deployment trusts an IdP issuer (see [Eneo](./eneo.md#per-user-sso-provisioning-enterprise_oauth-channels)); `publish_service_channel` over the management MCP or REST sets it directly. Each vendor adapter declares which channel credential modes it authenticates against (`endpointAuthModes`: static bearer everywhere, Eneo also per-user SSO). A public destination is additionally gated here: no session-intake capability (`PUBLIC_CHANNEL_CAPABILITY`) and only `public`-classified knowledge (`PUBLIC_CHANNEL_SENSITIVITY`).
2. Mint a dedicated grant with exactly the service's collections and capabilities. Normal service workflows never widen or reuse an existing grant.
3. Attach the channel with the publication intent persisted, BEFORE any external call. A direct MCP destination attaches a `direct_mcp` channel with no target.
4. An integration destination provisions through the integration adapter. Success clears the operation error; failure records `last_operation_error` on the channel (audited, never swallowed) and leaves the channel retryable. A direct MCP destination makes no external call and instead returns the one-time credential (the grant's cleartext plus the MCP endpoint URLs) for the show-once reveal.

After publication, edits to service knowledge or capabilities update each owned grant locally and automatically synchronize every managed integration. A downstream synchronization failure never rolls back the valid least-privilege local change: the affected channel records a failed `sync` operation and the service enters Attention. `sync_service_channel` retries from the recorded intent. `unpublish_service_channel` tears down downstream provisioning, revokes the dedicated grant, and removes the channel; a teardown failure keeps the channel with the error recorded.

Launch actions are adapter-owned. An Eneo assistant target resolves to its exact assistant chat and is labelled **Test service**. The advanced Eneo space-only target resolves to the space and is labelled **Open Eneo space**, never as a test. An OpenWebUI model target resolves to the OpenWebUI chat with the model preselected. Each adapter also declares whether its destination needs a separately picked end-user surface (`userSurface`): Eneo requires an assistant unless space-only is explicitly chosen; OpenWebUI's model preset is the surface.

## Legacy adoption

Deployments that predate services import their live deliveries via the migration inbox on `/services` (management ops `list_service_migration_inbox` / `migrate_eligible_services`):

- A grant auto-migrates when it is live, has a non-empty explicit collection ceiling, explicit non-privileged capabilities, exactly one independently detected delivery, and no conflicting service ownership. The adoption is idempotent, preserves the grant and its downstream delivery untouched, backfills managed publication intent from the binding, uses a deterministic slug and a neutral imported purpose, and marks the service `migrated`.
- A migrated service stays in **Attention** until an operator reviews purpose, audience, access, and destination and confirms (`confirm_service_migration`).
- Binding and completion-chat delivery are detected independently. Multiple-delivery candidates are quarantined with every detected mode shown; unrestricted, privileged, implicitly scoped, ambiguous, and conflicting candidates also land in the inbox with a named reason.
- Safe import runs as an idempotent, versioned reconcile-queue job on worker startup with a stable job id and a system audit actor. The UI exposes retry only when automatic reconciliation needs another attempt.

Adoption is how a deployment crosses onto this release, which removes the configured-endpoint generation entirely:

- A managed candidate's delivery is **re-synced immediately after adoption**: the provisioner swaps the installed URL to the channel's runtime endpoint (`/mcp/runtime/{ref}`), so the Eneo/OpenWebUI cutover is zero-touch. A failed sync lands on the channel row as a retryable operation error.
- A legacy knowledge endpoint's **DCAT config follows its collections** onto the adopted service (when the service's declared set covers the endpoint's), so `/dcat/{serviceSlug}` serves what the endpoint published.
- **Adoption preserves access, not configuration.** The grant, its ceiling, its capabilities and its content-tag slice carry over. The endpoints' model pins, rerank bindings, authority floor and groundedness sampling do not, because the derived surface has no per-endpoint parameters. Run `scripts/preflight-endpoint-policy.ts` against the old database first. It names every setting that will be lost and the [runtime policy](#runtime-policy) field that replaces it. See [runtime-endpoint.md](runtime-endpoint.md#configuration-does-not-come-across).
- **Before upgrading TO this release, the migration inbox must be empty.** Migration `0166` drops the `mcp_server` table behind a guard: any remaining row makes the migration refuse with an error naming the fix. On the previous release, run `list_service_migration_inbox` (scriptable over the management MCP for pre-upgrade checks), adopt the deliveries — or delete the endpoints deliberately — and then upgrade. See [Runtime endpoints](runtime-endpoint.md#upgrading-past-the-endpoint-generation).

`list_service_candidates` remains the read-only projection behind both flows.

## Authorization and audit

The dedicated `Service` RBAC subject allows viewers to read and editors to manage service metadata and knowledge. Channel mutations additionally require `manage ApiKey`.

Every mutation writes an `admin.service.*` audit entry. Service-driven channel-policy propagation happens inside the audited service command.
