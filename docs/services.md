# AI services (AI-tjänster)

An **AI service** is the operator-facing unit of responsibility in Ladan: an outcome such as “the Kolada assistant for analysts”. It is the primary object in the operator UI and brings the underlying control plane together without replacing it.

An operator manages five questions on the service:

1. **Purpose and audience** — why the service exists and who it serves.
2. **Knowledge** — the knowledge spaces it may answer from.
3. **Behavior** — the capability bundles it may expose.
4. **Channels** — where users can reach it.
5. **Quality** — whether the service is healthy, grounded, and useful.

Collections, sources, grants, endpoints, and integrations remain reusable building blocks. Their registries are available for advanced administration and troubleshooting, but they are not the primary workflow.

Source: `src/lib/services/**` (including `readiness.ts`, `query-stats.ts`, and `capability-groups.ts`), `src/lib/commands/services.ts`, `src/lib/schemas/service.ts`, and `src/app/[locale]/(app)/services/**`.

## Domain model

Three tables define the aggregate:

- `service` — slug, name, purpose, optional audience/owner, lifecycle archive marker, and the authoritative capability policy.
- `service_collection` — the authoritative knowledge policy.
- `service_channel` — one dedicated grant per channel, globally unique per grant, with an explicit mode:
  - `direct_mcp`
  - `managed_integration`
  - `completion_chat`

Channel intent is stored because it cannot safely be inferred from delivery state. A managed publication that has not completed is still a managed channel; it must not appear as direct MCP.

The live destination and sync state remain derived from `grant_target_binding`, `completion_endpoint`, and the delivery-status resolver.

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

## Readiness

`resolveServiceReadiness` folds the declaration and live control plane into one vocabulary:

- **Incomplete** — no knowledge or no channel. Surfaced in the UI as **Utkast** (draft).
- **Needs action** — waiting/out-of-sync/revoked channel, unrestricted or mismatched channel policy, or source health issues.
- **Ready** — declared knowledge, at least one live channel, and no policy or health issues.

The fold also returns non-blocking recommendations. A missing audience is a recommendation and never blocks Ready. It appears as an extra checklist row and in the recommended-next-step card.

The service overview turns each issue into a concrete next action.

## Service page structure

The service page leads with state, not building blocks:

- A readiness checklist replaces a raw issue list. Every readiness issue surfaces under exactly one checklist row (knowledge or channels), and a tinted card recommends the single next step: fix a blocking hole, fix the worst drift, set an audience, or test the service.
- **Behavior** is edited as three capability groups (Knowledge, Datasets, Tools) mapped over `capabilityScope`. Toggling a group writes the whole group through the update command, which re-syncs every live channel grant. Fine-grained capability selection stays in the edit dialog.
- **Channels** show their stored mode as a badge (Direct MCP, managed integration, completion chat) plus an explicit note that the channel follows the service policy. Destructive actions live in per-row menus with visible guard reasons.
- **Quality** shows three tiles: questions in the trailing 7 days, the grounded-answer share (queries with at least one source hit), and source health. The first two come from `query_signal` scoped to the service's channel grants and are empty when the query-tracking opt-in is off (fail-closed, same gate as the recorder).
- **Technical details** is a collapsed panel that consolidates the generated grants, MCP endpoint URLs, and any chat endpoint, with links to the underlying registries for troubleshooting.

The list page mirrors the same vocabulary: named fact rows (knowledge, channels, audience), a status pill, and one concrete footer action per state.

## Creation flow

The primary creation path is the goal-first builder opened from **AI services**:

1. Describe the user need.
2. Create or reuse knowledge spaces.
3. Choose behavior capabilities.
4. Publish through an integration, create direct MCP access, or leave the service as a draft.
5. Finish on the service page.

Service declaration is a required part of setup. Failure is surfaced to the operator instead of silently creating knowledge without the service abstraction.

A secondary blank-service form exists for operators who want to declare the outcome first and attach its building blocks manually.

## Reconciliation

`list_service_candidates` and `adopt_service_candidate` remain management operations for reconciling pre-service installations. Candidate grants are not mixed into the normal service list. Unrestricted grants must be restricted before adoption.

## Authorization and audit

The dedicated `Service` RBAC subject allows viewers to read and editors to manage service metadata and knowledge. Channel mutations additionally require `manage ApiKey`.

Every mutation writes an `admin.service.*` audit entry. Service-driven channel-policy propagation happens inside the audited service command.
