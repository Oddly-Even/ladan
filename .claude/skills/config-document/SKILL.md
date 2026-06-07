---
name: config-document
description: Use when editing src/lib/config-engine/**, src/lib/commands/config-versions.ts, the /config UI, or when adding/changing an operator CONFIGURATION capability (provider credentials, models, collections, crawl sources, MCP servers, completion endpoints, API-key scope). Captures the versioned config document model — drafts → validate → promote, active registry runtime reads, and anchor/state boundaries. Not for imperative/runtime actions (crawl runs, token rotation, migrations, OpenWebUI pairing).
---

# Configuration document

Operator configuration is one versioned document (`LadanConfigSpec`, `src/lib/config-engine/spec.ts`) stored in `config_version`. The active document is the runtime source of truth through `getActiveConfigRegistry()`. Relational rows remain for stable ids/FKs, operational state, and secrets; they are not authoritative config.

Source: `src/lib/config-engine/**` (spec, adapters, registry, plan, apply, export, validate, transforms, versions/store), `src/lib/commands/config-versions.ts`.

## The lifecycle

`createDraft` → `updateDraft` (saves raw, even if invalid) → `validateConfig` (located issues) → `promoteDraft` (ensures required anchors/secrets, marks the single `active`, supersedes the prior, invalidates the registry). `InvalidPlanError` before activation is what enforces "invalid can't go active".

- At most one `active` version (`config_version_one_active` partial unique index). Drafts are mutable scratch; active/superseded are immutable history.
- Identity is **natural key** (provider `{kind,label}`, model `{provider,modelName}`, slug, url, name) — never DB uuid.
- Seed an existing deployment with `bun run config:init` (idempotent: `exportSpec` → first `active`).

## Invariants (non-negotiable)

1. **The document is the runtime authority.** Add new configured behavior to the spec + registry first. Runtime readers should consume document values from `getActiveConfigRegistry()` and combine them with anchor ids/state as needed.
2. **Anchors are for stable handles only.** Keep relational rows where other data needs FKs, seq handles, secret storage, upload ownership, audit compatibility, or operational state. Do not treat anchor metadata as authoritative config.
3. **No dangling document references.** Declare refs for spec entries and validate them against the expanded candidate spec. Removing a resource from the active document disables runtime access/refresh while preserving anchors and indexed data; destructive cleanup is explicit.
4. **Secrets stay out of the document.** Spec carries `SecretRef` (`{from:env|file|literal}`) only; resolved when creating/updating secret-store rows. An adapter that needs a secret to create declares `requiredSecrets(s)` — surfaced as a draft warning, a promote-blocking error.
5. **Desired state only.** Imperative/runtime actions — trigger/cancel a crawl, rotate a token, run a model migration, pair/unpair OpenWebUI, sync robots — are NOT config. They stay as their own commands and never enter the document.

## Adding a config resource to the engine — checklist

1. `spec.ts`: a `Spec<Resource>Schema` composed from the create `*Shape`, uuid FKs replaced by natural-key refs, secrets by `SecretRef`. Add to `LadanConfigSpecSchema` + a type export.
2. `spec-utils.ts` / adapters: add stable spec keys, refs, and required-secret metadata for plan/validation.
3. `active-registry.ts`: expose runtime-ready maps by slug/ref/id and validate required anchors.
4. `transforms.ts`: `upsert<Resource>` / `remove<Resource>` pure transforms.
5. If it carries a stable physical identifier other data binds to (like `embedding_model.seq` → `ce_*` tables / `embedding_cache`), that identity must survive doc edits — keep it relational.
6. Tests: extend `tests/unit/config-spec.test.ts` + `tests/integration/config-{plan,apply,export,drafts}.test.ts` (create, in-place update, export→plan no-op, secret no-rotate).
7. Docs: `docs/declarative-config.md`.

## Validation — "see exactly what's wrong and where"

`validateConfig(authz, rawSpec)` (`validate.ts`) returns located `ConfigIssue[]` (each with `path`, `severity`, `kind`) + the `plan`:

- **structural** — zod issues with dotted paths (`embeddingModels.0.dim`). A structurally-invalid spec stops here (`plan` is null).
- **reference / duplicate / default** — from `plan.errors`.
- **secret** — a create missing a required secret: warning on a draft, blocking error at promote.

`ok` = no error-severity issues. Drafts save while not ok; only an ok spec promotes.
