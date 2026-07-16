# AI services (AI-tjänster)

An **AI service** is the operator-facing unit of responsibility in Ladan: an outcome such as “the Kolada assistant for analysts”. It is the primary object in the operator UI and brings the underlying control plane together without replacing it.

An operator manages five questions on the service:

1. **Purpose and audience** — why the service exists and who it serves.
2. **Knowledge** — the knowledge spaces it may answer from.
3. **Behavior** — the capability bundles it may expose.
4. **Channels** — where users can reach it.
5. **Quality** — whether the service is healthy, grounded, and useful.

Collections, sources, grants, endpoints, and integrations remain reusable building blocks. Their registries are available for advanced administration and troubleshooting, but they are not the primary workflow.

Source: `src/lib/services/**` (including `lifecycle.ts`, `migration.ts`, `document-stats.ts`, `query-stats.ts`, and `capability-groups.ts`), `src/lib/commands/services.ts`, `src/lib/schemas/service.ts`, and `src/app/[locale]/(app)/services/**`.

## Domain model

Three tables define the aggregate:

- `service` — slug, name, purpose, optional audience/owner, lifecycle archive marker, the authoritative capability policy, plus `origin` (`created` or `migrated`) and the migration review stamp (`migration_reviewed_at`/`_by`).
- `service_collection` — the authoritative knowledge policy.
- `service_channel` — one dedicated grant per channel, globally unique per grant, with an explicit mode:
  - `direct_mcp`
  - `managed_integration`
  - `completion_chat`

A managed channel also persists its **publication intent**: the vendor-neutral destination (`publication_target`: target type, connection, space, optional assistant, display names, never secrets), the last publish attempt and error, and the operator's access acknowledgment (time and actor). The intent is written before Ladan contacts the integration, so a failed or interrupted publish always leaves a visible, retryable channel.

Channel intent is stored because it cannot safely be inferred from delivery state. A managed publication that has not completed is still a managed channel; it must not appear as direct MCP.

The live destination and sync state remain derived from `grant_target_binding`, `completion_endpoint`, and the delivery-status resolver. The intent column is what SHOULD be provisioned; the binding is what IS.

## Authoritative policy

The service owns its knowledge and behavior policy:

- A channel grant must match the service’s collections exactly.
- A channel grant must match the service’s capability bundles exactly.
- Unrestricted grants cannot be attached to a service.
- Adding or removing knowledge updates every live service channel automatically.
- Changing service capabilities updates every live service channel automatically.
- The last knowledge space cannot be removed while a channel is active.

This prevents the declaration from drifting away from what users can actually reach. Grant pages remain useful for inspection, rotation, and advanced access administration, but ordinary service policy is edited once on the service.

## Lifecycle safety

Lifecycle operations never hide live delivery:

- A service with an active channel cannot be archived.
- A service with any channel cannot be deleted.
- A channel cannot be detached while its grant is active.

The operator must revoke or unpublish delivery first. This makes retirement explicit and prevents a deleted or archived service declaration from leaving an invisible working credential behind.

## Lifecycle

`resolveServiceLifecycle` folds the declaration, the document pipeline, and the live control plane into five states:

- **Draft** (`draft`): the declaration has a hole. No knowledge, no channel, or no documents at all. The builder resumes from here.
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
- **Channels** show their stored mode as a badge (Direct MCP, managed integration, completion chat) plus an explicit note that the channel follows the service policy. Destructive actions live in per-row menus with visible guard reasons.
- **Quality** shows three tiles: questions in the trailing 7 days, the grounded-answer share (queries with at least one source hit), and source health. The first two come from `query_signal` scoped to the service's channel grants and are empty when the query-tracking opt-in is off (fail-closed, same gate as the recorder).
- **Technical details** is a collapsed panel that consolidates the generated grants, MCP endpoint URLs, and any chat endpoint, with links to the underlying registries for troubleshooting.

The list page mirrors the same vocabulary: named fact rows (knowledge, channels, audience), a status pill, and one concrete footer action per state.

## The builder

The creation path is a full-page, resumable journey. `/services/new` collects name, purpose, audience, and owner; the moment that step is valid the service persists as a draft and the journey continues under `/services/[slug]/setup`. There is no setup-session state: the builder resumes from the persisted service, its attached knowledge, its upload jobs, and its publication intent, so the page can be left and reloaded at any point.

The setup steps:

1. **Knowledge**: a dedicated, isolated knowledge space is created and attached by default (`provision_service_knowledge`); reusing an existing space is an Advanced choice. Documents upload in batches with a confirmed classification (default `Internal`); a sensitivity the space's embedding model may not process blocks the upload. Per-file states (queued, indexing, ready, failed with retry) stay live.
2. **Behaviour**: the service starts with the minimum capabilities (`knowledge`). Temporary chat attachments are a separate group, off by default.
3. **Destination**: an existing Eneo connection, space, and optional assistant. The exact destination is shown and the operator must acknowledge that user membership is controlled in Eneo. Changing the destination invalidates the acknowledgment.
4. **Review and publish**: one summary of knowledge, documents, behaviour, classification, destination, and the actual access scope. Publishing begins as soon as uploads are queued; indexing continues asynchronously and the journey finishes on the service page.

Missing prerequisites (no default embedding model, no Eneo connection) surface as contextual guidance inside the affected step; the draft always survives the detour. The creation CTA is never hidden.

## Publication

`publish_service_channel` runs the orchestration in a fixed order:

1. Mint a dedicated grant with exactly the service's collections and capabilities. Normal service workflows never widen or reuse an existing grant.
2. Attach the channel with the publication intent and the access acknowledgment persisted, BEFORE any external call.
3. Provision the destination. Success clears the error; failure records `last_publish_error` on the channel (audited, never swallowed) and leaves the channel retryable.

`retry_service_publication` re-runs a failed publish from the recorded intent (idempotent: an already-provisioned channel just clears the stale error). `unpublish_service_channel` tears down the downstream provisioning, revokes the dedicated grant, and removes the channel; a teardown failure keeps the channel with the error recorded. Changing destination is unpublish followed by a fresh publish with a fresh acknowledgment.

## Legacy adoption

Deployments that predate services import their live deliveries via the migration inbox on `/services` (management ops `list_service_migration_inbox` / `migrate_eligible_services`):

- A grant auto-migrates when it is live, has a non-empty explicit collection ceiling, explicit non-privileged capabilities, and exactly one identifiable channel mode. The adoption is idempotent, preserves the grant and its downstream binding untouched, backfills the channel's publication intent from the binding, uses a deterministic slug and a neutral imported purpose, and marks the service `migrated`.
- A migrated service stays in **Attention** until an operator reviews purpose, audience, access, and destination and confirms (`confirm_service_migration`).
- Unrestricted, privileged, or implicitly-scoped grants land in the inbox with the reason named; the operator narrows the grant and adopts it through one audited operation (`adopt_service_candidate`).

`list_service_candidates` remains the read-only projection behind both flows. Existing deliveries keep functioning until reviewed.

## Authorization and audit

The dedicated `Service` RBAC subject allows viewers to read and editors to manage service metadata and knowledge. Channel mutations additionally require `manage ApiKey`.

Every mutation writes an `admin.service.*` audit entry. Service-driven channel-policy propagation happens inside the audited service command.
