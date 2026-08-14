# Curated knowledge spaces

A curated source is a hand-authored, markdown-based knowledge space inside a collection. Operators write documents in a web editor instead of crawling or pushing them. Curated documents flow through the same embedding and retrieval path as every other source, so they are searchable like anything else, and they are filterable on their own.

The on-disk and interchange format is the **Open Knowledge Format (OKF) v0.1** ([spec](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md)). A curated source exports and imports as an OKF bundle.

Source: `src/lib/curated/**`, `src/lib/commands/curated.ts`, `src/app/[locale]/(app)/collections/[slug]/curated/**`.

## Model

A curated source is a `data_source` of kind `curated`, owned 1:1 by a collection (like push). A collection may hold several curated sources alongside web, push, and dataset sources.

Each OKF concept is one `source_document` of kind `curated`:

- **Concept id** is the document's bundle path without the `.md` suffix, for example `services/permits/building`. It is the `external_id` (the per-source unique key). Its directory segments become the browse `path[]`, and its leaf is the title fallback.
- **Frontmatter** is YAML metadata. `type` is required. The recommended keys are `title`, `description`, `resource` (a URI for the underlying asset), `tags`, `timestamp` (ISO 8601, mapped to the document's modified date), and `integrity` (the document's [authority tier](authority-tiers.md)). Unknown keys are preserved verbatim in `metadata` so an export round-trips. `tags` labels are additionally normalized to controlled-vocabulary keys and materialized as filterable document tags (`source_document_tag`, see [tagging](tagging.md)) — labels matching no approved key are kept in `metadata` but not filterable.
- **Body** is markdown.

Concept ids are validated (`src/lib/curated/concept-id.ts`): no `.md` suffix, no leading slash, no `.`/`..` segments, no backslashes or control characters, and the reserved OKF filenames `index` and `log` are rejected as leaves.

## Ingestion

Curated writes reuse the push pipeline. A save writes the `source_document` row, a drain job chunks and embeds it, and a reconcile copies the vectors into the collection's Tier-2 search tables. The REST push routes stay push-only (`resolvePushCtx` asserts kind `push`); curated writes go through the command layer and a separate `resolveCuratedCtx`.

Curated documents get their own Tier-2 partition (`PageType` `curated`). `search_knowledge` returns them by default and accepts `types: ["curated"]` to retrieve only authoritative curated content.

A curated source defaults to the `user_generated` [authority tier](authority-tiers.md) until an operator elevates it. Set a document's tier with the OKF `integrity` frontmatter key (one of the ladder values). It maps to that one document's `source_document.authority_tier` and overrides the source default. Omit it to inherit the source's tier.

## Internal links

Curated documents may link to each other with plain GitHub-flavored markdown links to another concept's `.md` path:

- Bundle-root absolute (recommended): `[label](/services/permits/fees.md)`
- Relative to the linking document's directory: `[label](./fees.md)`

Links resolve to `source_document_relation` rows (`relationType` `related`). Resolution is relative to the linking document's containing directory, so from `services/permits/building` the link `./fees.md` resolves to `services/permits/fees`. Broken links (no such document) are tolerated, never an error, and surface as warnings in the editor (recomputed from the markdown, never stored in frontmatter). Renaming a document rewrites inbound links in sibling documents.

This link graph is curated-only. It is not enforced for crawled or pushed content, where the link structure cannot be controlled.

## Export and import

Export downloads the source as an OKF bundle zip: one `<concept-id>.md` per document (frontmatter plus body), plus a reserved root `index.md` carrying `okf_version`. The stored `metadata` is the canonical frontmatter; columns are mapped back only when the frontmatter omits a recommended key (`resource`, `timestamp`, `title`).

Import accepts a zip. Reserved files (`index.md`, `log.md`) are skipped. Every other `.md` must parse with a non-empty `type`, otherwise the whole import is rejected before any write. Import is two-pass: it upserts all documents first, then reconciles links across the full concept set (so a document may link to one that appears later in the bundle). Documents absent from the bundle are deleted.

Export and import round-trip semantically, not byte-for-byte: YAML comment, key order, and scalar formatting do not survive the parse plus JSONB store.

## DCAT

Curated documents are published on the DCAT files surface under `<collection>/curated/<source-slug>/<concept-id>.md`. See [DCAT](dcat.md).

## Choosing a source type

Curated is the right type when the knowledge only lives in staff heads (internal guidance, exceptions, routines, casework practice) and no website or open dataset captures it. For content already on a public website use a web source, for content owned by another system use the push API, and for public authority data use Open data.

The add-source picker exposes a **source-type advisor** to steer operators who are unsure. The operator describes the material in free text, the deployment helper model ranks which of the four types fits best with a one-line reason and a confidence, and picking a recommendation opens that type's existing create flow. The advisor only suggests and routes, it never creates a source, so it adds no audit row. It is hidden when no helper completion model is configured. Its spend is billed under the `operator-assist` feature. It is a web-console affordance only, not an MCP op.

Source: `src/lib/commands/source-type-advisor.ts`, `src/app/[locale]/(app)/_components/source-type-advisor.tsx`.

## Authoring aid

Curated authoring starts from a structure, not a blank page. A fixed catalog of document templates (incident report, FAQ, how-to, routine, decision record, and a plain note) seeds both the manual and the assisted flows. Each template carries an OKF `type`, a concept-id prefix, suggested tags, and an ordered section skeleton (a heading plus a one-line guidance prompt per section). Templates are bilingual code defaults, like the prompt recipes, so they are not part of the next-intl operator catalogs.

Source: `src/lib/curated-templates/**`, `src/lib/commands/curated-authoring.ts`.

**Scaffold.** In "New document" the operator picks a template. The dialog sets the OKF `type`, seeds the concept-id prefix, and pre-fills the body with the section skeleton. Choosing the blank document keeps the old free-form behaviour.

**Assisted draft.** "Draft with help" takes a template and a natural-language brief (for example a short incident write-up) and returns a structured draft loaded into the editor unsaved. The deployment helper completion model fills each section from the brief and never invents facts, so a section the brief does not cover stays empty. The required sections that ended up empty are flagged as a callout ("For a complete write-up, add ..."), which is the "gather enough information" signal. The operator augments the brief and re-drafts, or edits inline and saves. The button is hidden when no helper model is configured. Drafting is read-only and never writes on its own; saving goes through the normal Save (the existing `upsert_curated_doc` path). Its spend is billed under the `operator-assist` feature.

The same assistant is on the management MCP server: `list_curated_templates` returns the catalog, and `suggest_curated_doc` (read-only) drafts from a `templateId` and a brief, returning the draft plus the still-missing required sections. The operator confirms and saves with `upsert_curated_doc`. The `/document` prompt recipe drives this sequence in a chat client.

## Operating

Open a collection, add a Curated source, and edit in the workspace at `/sources/curated/<source-id>`. The same operations are available over the management MCP server: `create_curated_source`, `upsert_curated_doc`, `rename_curated_doc`, `delete_curated_doc`, `delete_curated_source`, `list_curated_sources`, `list_curated_templates`, `suggest_curated_doc`.
