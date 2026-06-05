---
name: config-document
description: Use when editing src/lib/config-engine/**, src/lib/commands/config-versions.ts, the /config UI, or when adding/changing an operator CONFIGURATION capability (provider credentials, models, collections, crawl sources, MCP servers, completion endpoints, API-key scope). Captures the versioned config document model — drafts → validate → promote → apply — and the sole-writer / no-dangling invariants. Not for imperative/runtime actions (crawl runs, token rotation, migrations, OpenWebUI pairing).
---

# Configuration document

Operator configuration is one versioned document (`LadanConfigSpec`, `src/lib/config-engine/spec.ts`) stored in `config_version`. The config-engine reconciles it into the live tables; the live tables are a **derived projection**, not an independent source of truth.

Source: `src/lib/config-engine/**` (spec, adapters, registry, plan, apply, export, validate, transforms, versions/store), `src/lib/commands/config-versions.ts`.

## The lifecycle

`createDraft` → `updateDraft` (saves raw, even if invalid) → `validateConfig` (located issues) → `promoteDraft` (applies + marks the single `active`, supersedes the prior). Promotion goes through `apply()`, which calls the per-resource commands in `src/lib/commands/**` — RBAC + per-resource audit preserved. `InvalidPlanError` before activation is what enforces "invalid can't go active".

- At most one `active` version (`config_version_one_active` partial unique index). Drafts are mutable scratch; active/superseded are immutable history.
- Identity is **natural key** (provider `{kind,label}`, model `{provider,modelName}`, slug, url, name) — never DB uuid.
- Seed an existing deployment with `bun run config:init` (idempotent: `exportSpec` → first `active`).

## Invariants (non-negotiable)

1. **Config is the writer of config tables.** Add a new config capability as a config-engine adapter (`adapters/<resource>.ts`, registered in `registry.ts`) + a pure transform (`transforms.ts`), reusing the existing `src/lib/schemas/**` create shapes. Do NOT add a new direct-mutate authoring path. The per-resource commands still exist — they are the mechanism `apply()` uses — but operator authoring flows through the document.
2. **No dangling references, ever.** An adapter declares its `refs(s)`; plan resolves them against live ∪ spec (so an intra-spec reference resolves). Removing a resource from the spec must delete everything depending on it (prune + FK `onDelete: cascade`). An orphaned row or M2M link is a bug.
3. **Secrets stay out of the document.** Spec carries `SecretRef` (`{from:env|file|literal}`) only; resolved at promote/apply. An adapter that needs a secret to create declares `requiredSecrets(s)` — surfaced as a draft warning, a promote-blocking error.
4. **Desired state only.** Imperative/runtime actions — trigger/cancel a crawl, rotate a token, run a model migration, pair/unpair OpenWebUI, sync robots — are NOT config. They stay as their own commands and never enter the document.

## Adding a config resource to the engine — checklist

1. `spec.ts`: a `Spec<Resource>Schema` composed from the create `*Shape`, uuid FKs replaced by natural-key refs, secrets by `SecretRef`. Add to `LadanConfigSpecSchema` + `MANAGED_RESOURCE_TYPES` + a type export.
2. `adapters/<resource>.ts`: `specKey`/`actualKey`/`list`/`fromDb`/`diff`/`create`/`update`/`delete`/`isExternallyManaged`, plus `refs` (existence-checked) and `requiredSecrets` if it needs one. `list`/writes go through the resource's commands.
3. `registry.ts`: register in dependency order (after everything it references).
4. `transforms.ts`: `upsert<Resource>` / `remove<Resource>` pure transforms.
5. If it carries a stable physical identifier other data binds to (like `embedding_model.seq` → `ce_*` tables / `embedding_cache`), that identity must survive doc edits — keep it relational.
6. Tests: extend `tests/unit/config-spec.test.ts` + `tests/integration/config-{plan,apply,export,drafts}.test.ts` (create, in-place update, export→plan no-op, secret no-rotate).
7. Docs: `docs/declarative-config.md`.

## Validation — "see exactly what's wrong and where"

`validateConfig(authz, rawSpec)` (`validate.ts`) returns located `ConfigIssue[]` (each with `path`, `severity`, `kind`) + the `plan`:

- **structural** — zod issues with dotted paths (`embeddingModels.0.dim`). A structurally-invalid spec stops here (`plan` is null).
- **reference / duplicate / default / immutable** — from `plan.errors`.
- **secret** — a create missing a required secret: warning on a draft, blocking error at promote.

`ok` = no error-severity issues. Drafts save while not ok; only an ok spec promotes.
