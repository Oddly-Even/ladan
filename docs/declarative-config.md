# Declarative configuration (plan / apply)

Operator configuration — provider credentials, models, collections, crawl/feed
sources, MCP servers, completion endpoints, API keys — can be described as a
single declarative document and reconciled into the deployment, Terraform-style:
`plan` shows the delta, `apply` converges to it. The same engine backs every
surface (management MCP tool, CLI, deploy step), and `export` produces a spec
from live state, so import and export are symmetric.

The document is also the operator authoring model: it can be **persisted and
versioned** (`config_version` table), edited as a **draft**, and **promoted** to
become the single active configuration. See "Versioned document" below.

Source: `src/lib/config-engine/**`. It sits **on top of** the command layer
(`src/lib/commands/**`) — every write flows through the same commands the web UI
and management MCP use, so RBAC (`authz.require`) and audit (`withAudit`) are
preserved. It is not a second way to mutate the DB; it is a desired-state driver
over the existing one.

**Prefer this over the imperative per-resource tools for structural or
multi-resource changes** — changing a server's auth mode, connecting a server to
collections, switching a server's kind, or editing several resources at once.
`export → edit → apply` reconciles the whole set in one pass; the per-resource
`create_*`/`update_*` tools are best for a single targeted edit, and some changes
(connecting collections, changing kind) aren't expressible through them at all.

## The spec

A `LadanConfigSpec` (zod-validated, `src/lib/config-engine/spec.ts`) is one
`version: 1` document with an array per resource type. Resources reference each
other by **natural key**, never by DB uuid, so a spec is portable across
deployments:

| Resource                                                                        | Natural key                                                                                         |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `providerCredentials`                                                           | `{kind, label}`                                                                                     |
| `embeddingModels` / `completionModels` / `rerankModels` / `transcriptionModels` | `{provider:{kind,label}, modelName}`                                                                |
| `collections`                                                                   | `slug`                                                                                              |
| `crawlSources`                                                                  | `url` (membership: `collections: slug[]` whole-site + `subScopes: [{collection, pathPrefix}]`)      |
| `dataSources`                                                                   | `{collection, slug}` — **push** sources only (web mirrors a crawl source; manual_upload is runtime) |
| `mcpServers`                                                                    | `slug` (`kind`: freeform / template / unified)                                                      |
| `completionEndpoints`                                                           | `slug` (refs a completion model + server slugs)                                                     |
| `apiKeys`                                                                       | `name`                                                                                              |

The spec is structural; deep rules (pricing consistency, immutability, "one
default per model family") are enforced by the commands at apply time, not
duplicated in the schema.

**MCP server reconfiguration.** A template server's `parameterValues` (e.g. the
collections a knowledge server searches), `auth` mode, and `templateId` (e.g.
`knowledge` → `open-eplatform`) are all updated **in place** on apply — the row
keeps its id, so api-key scopes and gateway memberships that reference it survive
the change. A server's `kind` (freeform / template / unified) is **immutable** —
changing it is a plan error; delete and recreate the server instead (its api-key
scopes and gateway memberships do not carry over to the new server).

A minimal example (`config/specs/example.json`):

```json
{
  "version": 1,
  "providerCredentials": [
    { "kind": "openai", "label": "main", "apiKeyRef": { "from": "env", "var": "OPENAI_API_KEY" } }
  ],
  "embeddingModels": [
    {
      "provider": { "kind": "openai", "label": "main" },
      "name": "small",
      "modelName": "text-embedding-3-small",
      "dim": 1536,
      "default": true
    }
  ],
  "collections": [{ "slug": "docs", "name": "Docs", "embeddingModel": "default" }],
  "mcpServers": [
    {
      "kind": "template",
      "slug": "docs-kb",
      "name": "Docs knowledge",
      "templateId": "knowledge",
      "parameterValues": { "collections": ["docs"] }
    }
  ]
}
```

## plan / apply / prune

- **`plan`** computes per-resource `create | update | delete | no-op` by pairing
  `specKey(s) === actualKey(a)`. It writes nothing. `errors` (immutable-field
  changes, unresolved refs, ambiguous keys) must be empty before an apply.
- **`apply`** executes the plan: create + update in dependency order (credentials
  → models → collections → crawl sources → MCP servers → API keys), a default-flip
  pass for the model "one default" singletons, then deletes in reverse order.
  Re-applying the same spec is a **no-op** (idempotent). There is no outer
  transaction — apply is fail-fast and convergent on re-run.
- **prune** (full sync) is opt-in per type via `managed.prune: [...]`. Types not
  listed are additive (rows absent from the spec are left alone). Pruning a type
  deletes its rows that the spec omits; `apply` refuses unless prune is confirmed
  (`--prune` on the CLI, `prune: true` on the MCP tool). `managed.protectExternallyManaged`
  (default true) shields upstream-provisioned rows from prune and update.

## Secrets

A spec never contains a secret value. Secret-bearing fields carry a `SecretRef`
(`{from:"env",var}` | `{from:"file",path}` | `{from:"literal",value}`) the engine
resolves to plaintext **only at apply time, only on create**:

- provider credential API key (`apiKeyRef`), crawl basic-auth (`httpAuth.passwordRef`).
- API-key tokens are **generated** on create; the one-time cleartext is returned
  in the apply result's `newSecrets` (store it then — not retrievable later). The
  web UI authors api-keys through the document too, so a newly-created grant's
  bearer surfaces in the `/config` promote result — not at create time. An
  api-key carries its full grant ceiling in the document: the `mcpServers` it is
  restricted to (when `scopeKind: "restricted"`), the `collections` and
  `capabilities` ceilings (empty ⇒ unrestricted on that axis), and `toolExposure`
  (`flat | discovery | code`). Rotating or revoking a token is a runtime action —
  not config — so it stays a direct command and takes effect immediately.

Apply **never rotates** a secret: re-applying a spec leaves existing token hashes
and ciphertext byte-identical. Export emits placeholder refs/previews, never
values, so `export → apply` is a no-op even for secret-bearing rows.

## Versioned document (drafts → validate → promote)

The spec can be stored and versioned instead of only passed as a file. Each
`config_version` row holds one `LadanConfigSpec`; at most one is **active** (the
currently-applied desired state, enforced by the `config_version_one_active`
partial unique index). Source: `src/lib/config-engine/versions/store.ts`,
`src/lib/commands/config-versions.ts`.

The authoring model is **draft-first** — no edit takes effect until promotion:

1. **Create a draft** (optionally forked from the active version).
2. **Edit** it freely. A draft may be invalid (even structurally); saving never
   blocks. Each save returns the full validation (see below), so you see exactly
   what's wrong and where, and resolve it iteratively rather than having to edit
   in a valid order.
3. **Validate** — `validateConfig` against the live deployment; there must be no
   error-severity issues.
4. **Promote** — applies the draft through the engine (the same per-resource
   commands, so RBAC + per-resource audit are preserved), then marks it active
   and supersedes the prior active. Promotion **refuses an invalid draft**
   (`InvalidPlanError` before anything is activated), so the active version is
   always one that applied cleanly.

Drafts hold only `SecretRef` placeholders — never plaintext. A promote may pass
a `resolvedSpec` (refs filled with operator-entered values) that is applied but
never written back, so secrets are supplied at promote time and never persisted.

History is immutable: active and superseded versions are never edited; rollback
is "fork an old version → promote".

### Validation — exactly what's wrong, and where

`validateConfig` (`src/lib/config-engine/validate.ts`) returns located
`ConfigIssue[]` (each `{ path, severity, kind }`) plus the `plan`:

- **structural** — zod issues with a dotted path into the spec
  (`embeddingModels.0.dim`). A structurally-invalid spec stops here (the engine
  can't plan it yet).
- **reference** — a typo'd provider / model / server ref, checked at plan time
  against live rows ∪ spec entries (so a reference to a resource created in the
  same spec resolves) — surfaced before promote, never a crash at apply.
- **duplicate / default / immutable** — duplicate natural keys, more than one
  default per model family, immutable-field changes.
- **secret** — a create that needs a secret (e.g. a provider's `apiKeyRef`) but
  carries none: a **warning** on a draft (supply it at promote), a
  **blocking error** at promote if still absent.

`ok` is true when there are no error-severity issues; only an `ok` spec promotes.

### Invariants

- **The live tables are a derived projection of the active document.** Operator
  configuration is authored through the document; the per-resource commands are
  the mechanism `apply()` uses to converge the tables, not a parallel authoring
  path. Imperative/runtime actions (trigger/cancel a crawl, rotate a token, run
  a model migration, pair/unpair OpenWebUI, sync robots) are **not** config and
  stay as their own commands.
- **No dangling references.** References resolve at plan time (above); removing a
  resource from the spec must remove everything that depends on it (prune + FK
  cascade) — never an orphaned row or M2M link. FK policy: **config → config**
  (incl. M2M join rows) is `cascade` (e.g. dropping a provider credential takes
  its models; dropping an MCP server takes its scope/attachment rows). **config →
  valuable data** is `restrict` — the corpus-protection ring: you cannot delete an
  `embedding_model` that still has `chunk` / `source_document` / `uploaded_file` /
  a pinning `collection` (migrate first), so a prune can never silently destroy
  indexed data. Source: `src/lib/db/schema.ts`; verified in
  `tests/integration/config-fk-cascade.test.ts`.

### Seeding an existing deployment

`bun run config:init` (idempotent) exports the live deployment to a spec and
persists it as the first `active` version — the config "data migration" for a
deployment that predates the document. A no-op once an active version exists.

## Modules (templates as Terraform modules)

`modules: [{ use: <templateId>, name: <slug>, with: {...} }]` instantiate an MCP
template and expand (before plan/apply) into concrete resources:

- a `parameter_form` template (`knowledge`, `grounding`, …) → one template MCP
  server whose `parameterValues` are the `with` inputs.
- a `collection_source` template (`open-eplatform`, `feeds`) → a dedicated
  collection + a crawl source (the setup's `requiredCrawlType` + defaults) + the
  template MCP server bound to it. This is the declarative form of the
  "new from template" wizard (`src/lib/mcp/template-setup.ts`).

Expansion is a pure function of the inputs. Export is **flat** — it emits concrete
resources, not `modules[]`, so a module-authored spec round-trips behaviorally
(same resources) but not as module calls.

## Surfaces

- **Management MCP** — stateless: `plan_config`, `apply_config` (destructive;
  prune gated by the elicitation confirm), `export_config`. Versioned document:
  `list_config_versions`, `get_config_version`, `create_draft`, `update_draft`,
  `validate_config`, `promote_config` (destructive; prune gated), `discard_draft`,
  `diff_config_versions`. See `docs/management-mcp.md`.
- **CLI** — stateless: `bun run config:plan <file>`,
  `bun run config:apply <file> [--dry-run] [--prune]`, `bun run config:export`.
  Versioned document: `bun run config:init` (seed active from live),
  `bun run config:versions`,
  `bun run config:draft <file> [--fork] [--label <l>]`,
  `bun run config:validate <id>`, `bun run config:promote <id> [--prune]`. Specs
  are JSON; sample specs live in `config/specs/`.
- **Operator UI** — the `/config` workbench: version history, fork a draft, edit
  with live validation, and promote.
- **Deploy step** — run the CLI as a pipeline step after `bun run db:migrate`,
  e.g. `bun run config:apply config/specs/prod.json` (add `--prune` to fully sync).
  This is the GitOps path: commit the spec, apply it on deploy.

## Limitations

- Provider credentials have no update path (no service) — a `baseUrl`/secret change
  is a plan error advising delete + recreate.
- Model `modelName` / `dim` / provider are immutable — changing them is a plan
  error (register a new model and migrate).
- `api_key.name` is not DB-unique; two live keys with one name are flagged
  ambiguous and must be resolved before apply.
- Export does not reconstruct `modules[]` (flat only).
