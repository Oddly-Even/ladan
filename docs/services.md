# Services (Tjänster)

A **service** is the operator-facing aggregate over the control plane: an outcome such as "the Kolada assistant for analysts", declared once and tracked on `/services`. A service holds a purpose, an audience, an owner, its **knowledge** (collections), and its **channels** (each channel is one grant). It replaces nothing underneath — grants keep doing authorization, collections keep holding content, endpoints keep serving. The service layer only names the outcome they add up to and derives whether it is actually reaching users.

Source: `src/lib/services/**`, `src/lib/commands/services.ts`, `src/lib/schemas/service.ts`, `src/app/[locale]/(app)/services/**`.

## Domain model

Three tables (`service`, `service_collection`, `service_channel` in `src/lib/db/schema.ts`):

- `service` — slug, name, purpose, optional audience and owner, `archived_at` for the soft lifecycle.
- `service_collection` — the declared knowledge. One collection per service can be `primary` (enforced by a partial unique index); the rest are `supporting`.
- `service_channel` — one grant per row, globally unique per grant: a grant serves exactly one service. The row holds only a label. Destination and sync state are **derived** from `grant_target_binding` and `completion_endpoint` at read time, exactly as the chain surfaces do it, so a service page can never disagree with the grant page it links to.

Channel type derivation: a target binding means a managed integration (Eneo, OpenWebUI), a `completion_endpoint.grant_id` match means the completion API, neither means direct MCP access. Source: `src/lib/chain/delivery-status.ts`.

Invariants the command layer enforces:

- A channel's grant ceiling must be a **subset** of the service's collections. Attaching a wider grant fails with the offending count. Attaching an **unrestricted** grant (empty ceiling) requires an explicit `acceptUnrestricted: true`.
- Detaching a collection is blocked while an attached channel's grant still reaches it.
- Deleting or archiving a service removes only the declaration and its link rows. Grants, collections, endpoints, and downstream integration resources are never touched.
- Readiness is derived, never stored.

## Readiness

`resolveServiceReadiness` (`src/lib/services/readiness.ts`) folds the declaration and the live control plane into one vocabulary, act-on-worst:

- **incomplete** — the declaration has a hole: no knowledge, or no channel ("indexed but not published").
- **attention** — connected but drifted: a channel out of sync, waiting, or revoked, a grant widened past the service's knowledge after attach, or failing sources in a declared collection.
- **ready** — knowledge declared, at least one live channel, no issues.

Every issue on the service page links to the control-plane page that fixes it (the grant page, the collection page, `/integrations`).

## Candidates and adoption

Before services exist, `/services` shows **candidates**: a read-only projection (`src/lib/services/candidates.ts`) that re-groups the current configuration. Every grant that something actually serves — an integration binding, an enabled chat endpoint, or live direct-MCP use — is one candidate, with its ceiling as knowledge. Headless grants that have never been used are listed apart as technical access. Unrestricted grants carry a review flag.

"Adopt as service" (`adoptServiceCandidateCommand`) turns a candidate into a persistent service: it creates the service, declares the grant's ceiling as knowledge, and attaches the grant as the first channel. It composes the ordinary create/attach commands, so every step has its own RBAC check and audit row, and nothing downstream is recreated or re-provisioned. Grants already adopted disappear from the candidate list.

## Build wizard

The goal-first build wizard (`/collections`, "Bygg") declares a service for every package it assembles: the operator's goal becomes the purpose, the applied spaces become the knowledge (first one primary), and the slug derives from the name with server-side dedupe (`createServiceFromSetupCommand`). The expose step then attaches the freshly minted grant as the first channel, before provisioning, so a provisioning failure still leaves a draft service whose page shows the recoverable next step. Choosing "later" leaves the service without channels — it appears on `/services` as incomplete ("indexed but not published"). Widening an existing grant does not attach a channel: a shared grant may reach other services' knowledge, and a grant serves exactly one service.

## Authorization and audit

A dedicated `Service` RBAC subject (`src/lib/auth/rbac.ts`): viewers read, editors manage the service's fields and knowledge. Channel attach/detach additionally requires `manage ApiKey`, so anything credential-touching stays admin-only. Every mutation writes an `admin.service.*` audit row.

## Management MCP ops

The registry projects the full surface: `list_service_candidates`, `list_services`, `get_service`, `create_service`, `update_service`, `archive_service`, `unarchive_service`, `delete_service`, `attach_service_collection`, `detach_service_collection`, `attach_service_channel`, `detach_service_channel`, and `adopt_service_candidate`. The same commands back the web actions in `src/app/actions/services.ts`.
