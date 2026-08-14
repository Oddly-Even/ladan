# Tagging (controlled vocabulary + AI assist)

Tags label collections and web sources so operators can group and filter them.
Manual free-form tagging drifts. Without a canonical list, the same idea ends up
as several near-duplicate tags ("Building permits", `building-permits`,
`bygglov`), and the set grows past the point of being useful.

Ladan keeps tagging consistent with a **controlled vocabulary**. An
operator-approved, bounded set of canonical tags is the only thing AI assignment
draws from, so the unique-tag count cannot grow on its own. A helper model
proposes the vocabulary and suggests which approved tags apply to each resource.
The operator approves. The operator is always in the loop, there is no
background auto-apply.

## The two layers

- **Vocabulary** (`tag_vocabulary`) holds the allowed VALUES. Each row is a
  canonical `key`, a display `label`, an optional one-line `description`, an
  optional `facet` (`topic`, `content-type`, or `audience`), a `status`
  (`candidate` or `approved`), and a `source` (`ai` or `operator`). Only
  `approved` keys may be assigned.
- **Assignments** (`resource_tag`) hold the per-resource tags, unchanged from the
  manual tagging that already existed. AI-applied tags are normal `kind='user'`
  rows. Their provenance lives on the vocabulary row, not the assignment.

## Content tags vs domain tags (the `scope` field)

`resource_tag.scope` records what a tag is FOR, orthogonal to `kind` (who applied
it):

- **`content`** (the default) tags organize and filter the corpus. The controlled
  vocabulary governs them, and they fill every surface this doc describes.
- **`domain`** tags group collections for end-user ABAC access scoping. An
  `api_key_user_binding` maps a verified JWT claim (role or group) to a domain
  tag key, and access narrows to the collections bearing it
  (`listResourceIdsByTagKeys` matches `scope='domain'` only). Domain tags are a
  separate namespace: they are excluded from the vocabulary, the consolidate
  list, and `tagUsageCounts`, and they render with a distinct badge. Set them with
  the "Domäntagg" bulk action on the collections list or `set_collection_tags`
  with `scope: "domain"`.

The two scopes never bleed into each other. A content re-tag leaves domain tags
intact, and an ABAC binding can never resolve a content tag that happens to share
a key.

The structural guarantee: per-resource suggestion classifies against the approved
vocabulary only, and the hydrator drops any key the model invents. Assignment can
never add a tag that is not already in the bounded set.

## What gets tagged

Tagging covers **collections** (kunskapsytor) and **sources**. The
`/collections`, `/crawls`, and `/sources` lists filter by tag.

Sources are tagged on their canonical entity so the lists never diverge. A
`/sources` row maps to a `data_source`, and web rows are backed by a shared
`crawl_source`. Tagging a web row writes to that `crawl_source`, the same tags
`/crawls` shows and filters. Tagging a push / upload / dataset / curated row
writes to its `data_source`. The AI tagger (suggest/apply) targets collections
and crawl sources.

The **Add tags** sidebar is the per-resource manual editor: type a freeform tag
or pick an existing one, remove with a chip's x, and save. It is on the
collection, crawl-source, dataset, and push detail pages, and as a per-row
action on the `/collections`, `/crawls`, and `/sources` tables. AI **Suggest**
appears inside the sidebar for collections and crawl sources. The bulk "Tag"
action on each list opens the same sidebar (with vocabulary + in-use suggestion
chips) and applies the chosen tag to every selected row.

## Document tags and the search filter

Beyond collections and sources, individual documents carry content tags in a
dedicated junction (`source_document_tag` — a real FK with cascade, not the
polymorphic `resource_tag`, because documents number in the hundreds of
thousands). Three write paths, all restricted to approved vocabulary keys
(unapproved keys are silently dropped, never an error):

- **Push payloads.** The push API's document body accepts `tags: [...]` —
  replaced wholesale on every push that includes the field, applied even when
  the content itself is unchanged (tags live outside the content hash, so
  retagging never re-embeds). Dropped keys are echoed back as `ignoredTags`.
- **Curated frontmatter.** OKF `tags:` labels are normalized to vocabulary keys
  and materialized as document tags; the verbatim labels stay in `metadata` for
  export round-trip.
- **Operator command.** `set_document_tags` (management MCP + web action)
  replaces a document's operator tags; pipeline tags stay untouched, so a
  re-sync and an operator edit never clobber each other.

Tags are a retrieval axis: `filters.tags` on `search_knowledge` /
`deep_retrieve` / `research` / `browse_documents` matches a document when it
**or its owning source** carries a requested key — so source-level tagging
(the existing Add-tags sidebar) makes content filterable before any
per-document tag exists. A grant's knowledge axis can pin a tag slice
(avgränsning) that callers only narrow within; see
[rag-retrieval-modes.md](rag-retrieval-modes.md) and
[access-model.md](access-model.md). The vocabulary table on `/tags` shows each
key's document reach (the Dokument column) so an operator can see what a slice
would cover before scoping a grant by it.

Source: `src/lib/document-tags.ts`, `src/lib/data-sources/documents.ts`,
`src/lib/commands/tags.ts`.

## The /tags surface

The Tags page is where the vocabulary is curated:

- **Suggest a vocabulary.** A helper-model call reads your knowledge spaces, web
  sources, and the free-form tags already in use, then proposes a small canonical
  set (default ceiling 24). Each candidate carries a label, key, optional facet
  and description, and a `mergeFrom` list of existing free-form keys it should
  absorb. You pick which candidates to approve.
- **Add tag.** The manual path next to the AI flow: a label (the key is derived
  from it), an optional description, and an optional facet, added straight into
  the approved vocabulary with `source: "operator"`. An existing candidate is
  promoted; an already-approved key is reported back, never overwritten.
- **Approved vocabulary table.** The canonical tags with per-key usage counts.
  Delete the ones that no longer fit.
- **Tags outside the vocabulary.** Content tags in use that are not approved yet,
  each with a "merge into" control that rewrites every assignment of the old key
  to a canonical one. This is how an existing ad-hoc corpus collapses into the
  controlled set. The section is always visible (with an empty state) so it stays
  discoverable.

Per resource, the **Add tags** sidebar on the collection detail page is the
manual editor: type a freeform tag or click an approved one, remove with the
chip's x, and save. AI **Suggest** lives inside the sidebar as a feature that
classifies the space against the approved vocabulary and offers the matches to
add.

## The model never drives a mutation

The helper model only proposes. Both flows re-resolve its output before anything
is written:

- Vocabulary candidates are re-slugified, deduped, clamped to the requested
  maximum, and dropped when they collide with an already-approved key. `mergeFrom`
  entries are kept only when they are real off-vocabulary tag keys.
- Per-resource suggestions are filtered to the approved vocabulary. A key the
  model invents is dropped before the operator sees it.

The deployment must have a default helper completion model configured (under
Models). When none is set, the assistant reports that instead of guessing. Helper
calls record usage under the `tag-vocabulary` and `tag-assignment` call phases,
both in the `operator-assist` cost feature.

## Surfaces

The behavior lives in shared commands, called from both the web UI and the
[management MCP server](./management-mcp.md), so the two never drift:

- `list_tag_vocabulary` (read) returns the vocabulary plus per-key usage.
- `add_tag_vocabulary_entry` hand-adds one canonical tag as approved.
- `suggest_tag_vocabulary` (read) proposes a bounded vocabulary.
- `apply_tag_vocabulary` approves entries and merges off-vocabulary tags.
- `suggest_resource_tags` (read) classifies collections or sources against the
  approved set.
- `apply_resource_tags` adds the chosen approved tags to one resource.

## Audit

Adding, approving, merging, and deleting vocabulary tags audit under
`admin.tag_vocabulary.update`. Applying tags to a resource composes the existing
audited tag setters, so each assignment carries its own row
(`admin.collection.update` or `admin.crawl_source.update` with a `set-tags`
subtype).

Source: `src/lib/tag-vocabulary.ts`, `src/lib/commands/tags.ts`,
`src/lib/schemas/tag-vocabulary.ts`, `src/app/actions/tags.ts`,
`src/app/[locale]/(app)/tags/**`,
`src/app/[locale]/(app)/_components/resource-tag-editor.tsx`,
`src/lib/commands/collections.ts` (`setCollectionContentTagsCommand`),
`src/lib/commands/sources.ts` (`setSourceContentTagsCommand`,
`setDataSourceTagsCommand`, `setDataSourceContentTagsCommand`),
`src/app/actions/sources.ts` (`bulkTagSourceRowsAction`,
`setSourceContentTagsAction`, `setDataSourceContentTagsAction`),
`src/app/actions/tags.ts` (`listContentTagOptionsAction`),
`src/lib/mcp/tools/management/registry.ts` (`list_tag_vocabulary`,
`add_tag_vocabulary_entry`, `suggest_tag_vocabulary`, `apply_tag_vocabulary`,
`suggest_resource_tags`, `apply_resource_tags`).
