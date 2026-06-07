# Declarative configuration (plan / apply)

Operator configuration — provider credentials, models, collections, crawl/feed
sources, MCP servers, completion endpoints, API keys — can be described as a
single declarative document. The active `config_version` document is the runtime
source of truth: request paths read it through a short-lived in-memory registry,
while relational rows remain as stable anchors for FKs, operational state, and
secret material. `plan` shows the document delta, `apply` stores an inline spec
as a new active version and ensures the required anchors/secrets exist.

The document is also the operator authoring model: it can be **persisted and
versioned** (`config_version` table), edited as a **draft**, and **promoted** to
become the single active configuration. See "Versioned document" below.

Source: `src/lib/config-engine/**`. It sits **on top of** the command layer
(`src/lib/commands/**`) for anchor/secret creation and audited runtime writes,
but configured names, refs, template parameters, API-key grant scopes, and crawl
settings come from the active document at runtime.

**Prefer this over the imperative per-resource tools for structural or
multi-resource changes** — changing a server's auth mode, connecting a server to
collections, switching a server's kind, or editing several resources at once.
`export → edit → apply` replaces the active document in one pass. The
per-resource `create_*`/`update_*` tools are best for runtime actions and legacy
single-resource workflows; structural configuration should move through the
document so it is versioned and promoted atomically.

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
`knowledge` → `open-eplatform`) take effect from the active document. The
`mcp_server` row is a stable slug/id anchor, so uploaded files, audit history,
API-key grants, and compatibility references survive the change.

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

## plan / apply / deletion by absence

- **`plan`** computes per-resource `create | update | delete | no-op` by pairing
  the candidate spec against the active spec. It writes nothing. `errors`
  (duplicate refs, unresolved refs, invalid defaults) must be empty before an
  apply or promote.
- **`apply`** validates an inline spec, ensures runtime anchors and required
  secrets exist, stores the spec as the new active version, and invalidates the
  in-process registry cache. Re-applying the same spec is a document no-op.
- **Deletion** is represented by absence from the active document. Removing a
  collection, source, server, model, or grant disables runtime access/refresh
  through the registry, but does not automatically delete live data or anchor
  rows. Destructive cleanup remains an explicit runtime/admin operation.

## Secrets

A spec never contains a secret value. Secret-bearing fields carry a `SecretRef`
(`{from:"env",var}` | `{from:"file",path}` | `{from:"literal",value}`) the engine
resolves to plaintext only when creating or updating the corresponding
secret-store row:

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
active runtime configuration, enforced by the `config_version_one_active`
partial unique index). Source: `src/lib/config-engine/versions/store.ts`,
`src/lib/commands/config-versions.ts`.

The authoring model is **draft-first** — no edit takes effect until promotion:

1. **Create a draft** (optionally forked from the active version).
2. **Edit** it freely. A draft may be invalid (even structurally); saving never
   blocks. Each save returns the full validation (see below), so you see exactly
   what's wrong and where, and resolve it iteratively rather than having to edit
   in a valid order.
3. **Validate** — `validateConfig` against the document semantics and available
   anchors/secrets; there must be no error-severity issues.
4. **Promote** — ensures required anchors/secrets, marks the draft active,
   supersedes the prior active, and invalidates the registry in the current
   process. Promotion **refuses an invalid draft** (`InvalidPlanError` before
   anything is activated), so the active version is always usable.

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
- **reference** — a typo'd provider / model / server / collection ref, checked
  against the candidate spec after module expansion — surfaced before promote,
  never a crash at apply.
- **duplicate / default** — duplicate natural keys, more than one default per
  model family.
- **secret** — a create that needs a secret (e.g. a provider's `apiKeyRef`) but
  carries none: a **warning** on a draft (supply it at promote), a
  **blocking error** at promote if still absent.

`ok` is true when there are no error-severity issues; only an `ok` spec promotes.

### Invariants

- **The active document is the runtime source of truth.** The registry exposes
  configured providers, models, collections, crawl sources, MCP servers,
  completion endpoints, and API-key grants by slug/ref/id. Runtime code combines
  those document values with anchor ids and operational state from the DB.
- **Anchors are not authoritative config.** Relational rows keep stable ids for
  chunks, embeddings, uploaded files, crawl runs, audit, and secret/runtime
  state. Names, memberships, templates, scopes, and configurable settings come
  from the active document.
- **No implicit data destruction.** References resolve at plan/validate time.
  Removing a resource from the document disables it at runtime while preserving
  anchors and indexed data; explicit admin cleanup handles destructive removal.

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

- **Management MCP** — stateless: `plan_config`, `apply_config`, `export_config`.
  Versioned document:
  `list_config_versions`, `get_config_version`, `create_draft`, `update_draft`,
  `validate_config`, `promote_config`, `discard_draft`, `diff_config_versions`.
  See `docs/management-mcp.md`.
- **CLI** — stateless: `bun run config:plan <file>`,
  `bun run config:apply <file> [--dry-run]`, `bun run config:export`.
  Versioned document: `bun run config:init` (seed active from live),
  `bun run config:versions`,
  `bun run config:draft <file> [--fork] [--label <l>]`,
  `bun run config:validate <id>`, `bun run config:promote <id>`. Specs
  are JSON; sample specs live in `config/specs/`.
- **Operator UI** — the `/config` workbench: version history, fork a draft, edit
  with live validation, and promote.
- **Deploy step** — run the CLI as a pipeline step after `bun run db:migrate`,
  e.g. `bun run config:apply config/specs/prod.json`. This is the GitOps path:
  commit the spec, apply it on deploy.

## Limitations

- Provider credentials have no update path (no service) — changing `baseUrl` or
  rotating a secret still requires explicit runtime handling.
- Model `modelName` / `dim` / provider are stable natural identity. Register a
  new model and use model migration for corpus cutovers.
- `api_key.name` should remain unique in the document. Existing duplicate DB
  anchors must be resolved before they can be represented cleanly.
- Export does not reconstruct `modules[]` (flat only).
