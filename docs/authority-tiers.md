# Authority tiers (provenance-aware retrieval)

Ladan tags every source with a provenance tier and filters retrieval by it. A grant
that must ground answers in law and official guidance refuses to read forum posts or
stale crawl. This is the integrity half of a Biba model applied to RAG.

## The ladder

Five ordered tiers, highest authority first:

| Tier                 | Rank | Meaning                                             |
| -------------------- | ---- | --------------------------------------------------- |
| `primary_law`        | 5    | Statutes and regulations (SFS)                      |
| `authority_guidance` | 4    | Official agency guidance, vetted operator knowledge |
| `official_site`      | 3    | An authority's own website, e-services, datasets    |
| `general_web`        | 2    | Generic crawled web                                 |
| `user_generated`     | 1    | Forums, unverified content                          |

The order is data, not code. `AUTHORITY_TIERS` is an ascending array and a tier's
1-based index is its rank. The SQL rank (`array_position` over the same list) and the
TypeScript rank cannot drift.

## Where the tier lives

The source of truth is `data_source.authority_tier`. It is denormalized onto every
`source_document` that source owns, so retrieval filters the existing `sd` alias the
same way it filters `effective_date` and `path_text`. The tier is not part of any
content hash. Re-tiering a source rewrites the denormalized column and never triggers
a re-embed.

Operator-provided content sets its own per-document tier:

- File uploads carry an `authority_tier` chosen at upload time on `uploaded_file`. The
  ingest worker copies it onto the file's `source_document`.
- Curated (OKF) documents read an optional `integrity` frontmatter key. It maps to that
  one document's tier. A vetted statute summary reads `authority_guidance` while a draft
  note in the same source stays `user_generated`.

## Defaults

New and backfilled content starts at the bottom. Generic web, push, dataset, and file
sources default to `general_web`. Curated sources default to `user_generated`. Nothing
is trusted until an operator elevates it, so a floor is meaningful from day one. The
per-kind default is a starting value, never a ceiling. The operator raises any source
or first-party upload to any tier.

Catalog connectors are the exception. They seed their declared tier on install. The
Riksdagen SFS feed installs as `primary_law`. Riksdagen preparatory works (propositioner,
betänkanden, SOU, Ds) install as `authority_guidance`.

## The retrieval floor (Biba "no read down")

A grant has an integrity level, its `authority_floor`. `search_knowledge` returns only
content at or above it. Untiered rows coalesce to `general_web` so a floor admits or
rejects them deterministically.

Set the floor on the `search_knowledge` tool config (the `authority_floor` template
parameter). The LLM caller raises the floor per query through `filters.authority_floor`
but never lowers it below the operator's setting. A subject raises its own integrity
level, it does not lower it. Session-file hits carry no tier and drop out when a floor
is set.

## Answer integrity (low-water-mark) and mixing

A synthesized answer is only as trustworthy as its lowest-tier cited source. `search_knowledge`
reports a provenance envelope on every result:

- A per-tier histogram of the returned hits.
- The effective integrity, the minimum tier present (the Biba low-water-mark).
- A `mixed` flag when the set spans more than one tier.

The envelope rides in three places. A model-visible `Provenance:` line sits next to the
Coverage line. `structuredContent.provenance` and `_meta.ladan.provenance` mirror it for
structured hosts. Each hit's attribution header and `_meta.ladan.authorityTier` carry the
hit's own tier, so the model cites "per SFS" against "a forum post".

Set `no_mix` on the tool config to collapse a tier-spanning result set to its highest tier
present. Lower-tier hits drop before rendering. Default off, because keeping every hit
above the floor and reporting the low-water-mark preserves recall.

## Tier on every source-returning tool

Each tool that returns a source or document carries its tier, so a client never has to
guess. `search_knowledge`, `expand_context`, and `deep_retrieve` render through one
formatter, so they share the per-hit tier and the provenance envelope. `overview`,
`deep_research`, and `file_workbench_qa` carry `authority_tier` on each citation.
`get_document`, `browse_documents`, `list_recent_changes`, `search_eservices`,
`search_feeds`, and `get_lineage` each include `authority_tier` on the document or hit
they return. `get_lineage` reports it as part of the provenance chain.

## Setting a source's tier

The operator sets a tier from the Sources table (Set authority tier) or over MCP with
`set_source_authority_tier`. Both run the same command. It updates `data_source.authority_tier`
and re-tiers every `source_document` the source owns in one transaction. No re-embed and
no reconcile run, because search reads the tier live.

## Worked connector: Riksdagen SFS

Install the `riksdagen-sfs` catalog entry. The created source carries `authority_tier =
primary_law`. A `search_knowledge` grant with `authority_floor = official_site` returns the
statutes and excludes general web content in the same collection. Each citation shows
`primary law`, and the envelope reports `effective integrity: primary_law`.

Source: `src/lib/authority/tiers.ts`, `src/lib/authority/sql.ts`, `src/lib/mcp/search-service.ts`,
`src/lib/mcp/tools/search-knowledge.ts`, `src/lib/source-catalog/feeds.ts`,
`src/lib/commands/sources.ts`.
