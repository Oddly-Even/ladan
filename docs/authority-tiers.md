# Authority tiers (provenance-aware retrieval)

Ladan tags every source with a provenance tier and filters retrieval by it. A grant
that must ground answers in approved policy and signed contracts refuses to read drafts
or stale crawl. This is the integrity half of a Biba model applied to RAG.

The tier ranks a source's verification state as a citable reference, not the seniority
of its author. An unratified draft is low-integrity even when a senior person wrote it.
It earns rank as it is reviewed, approved, and finally codified in a contract or in law.
Confidentiality (how sensitive the content is) is a separate axis. See
[Data sensitivity](data-sensitivity.md).

## The ladder

Five ordered tiers, highest authority first:

| Tier                   | Rank | Meaning                                          |
| ---------------------- | ---- | ------------------------------------------------ |
| `contractual_or_legal` | 5    | Contracts, statutes, regulations. Codified.      |
| `approved`             | 4    | Approved or published guidance, vetted knowledge |
| `reviewed`             | 3    | Reviewed but not formally approved               |
| `draft`                | 2    | Generic crawled web, unreviewed working material |
| `unverified`           | 1    | Raw user-generated or unattributed content       |

The order is data, not code. `AUTHORITY_TIERS` is an ascending array and a tier's
1-based index is its rank. The SQL rank (`array_position` over the same list) and the
TypeScript rank cannot drift. Both axes build on one ordered-label primitive in
`src/lib/lattice/`.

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
  one document's tier. A vetted policy summary reads `approved` while a draft note in
  the same source stays `unverified`.

## Defaults

New and backfilled content starts low. Generic web, push, dataset, and file sources
default to `draft`. Curated sources default to `unverified`. Nothing is trusted until an
operator elevates it, so a floor is meaningful from day one. The per-kind default is a
starting value, never a ceiling. The operator raises any source or first-party upload to
any tier.

Catalog connectors are the exception. They seed their declared tier on install. The
Riksdagen SFS feed installs as `contractual_or_legal`. Riksdagen preparatory works
(propositioner, betänkanden, SOU, Ds) install as `approved`.

## The retrieval floor (Biba "no read down")

A grant has an integrity level, its `authority_floor`. `search_knowledge` returns only
content at or above it. Untiered rows coalesce to `draft` so a floor admits or rejects
them deterministically.

Two floors combine, and the effective one is the **higher** of them:

- The **operator floor**, a service's `authorityFloor` in its
  [runtime policy](services.md#runtime-policy). Every channel of that service enforces it.
- The **caller floor**, set per query through `filters.authority_floor`.

A subject raises its own integrity level, it does not lower it: a caller asking for a
floor below the service's gets the service's, and a request for a higher one is honoured.
Session-file hits carry no tier and drop out whenever a floor is active.

The floor attenuates in the opposite direction from every reach axis, so delegation
follows it: a caller minting or editing policy may raise a floor it inherits, never lower
or clear it (`RUNTIME_POLICY_FLOOR_LOWERED`).

## Answer integrity (low-water-mark) and mixing

A synthesized answer is only as trustworthy as its lowest-tier cited source.
`search_knowledge` reports a provenance envelope on every result:

- A per-tier histogram of the returned hits.
- The effective integrity, the minimum tier present (the Biba low-water-mark).
- A `mixed` flag when the set spans more than one tier.

The envelope rides in three places. A model-visible `Provenance:` line sits next to the
Coverage line. `structuredContent.provenance` and `_meta.ladan.provenance` mirror it for
structured hosts. Each hit's attribution header and `_meta.ladan.authorityTier` carry the
hit's own tier, so the model cites "per the signed contract" against "a working draft".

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

Uploaded files carry a per-file tier. The operator sets it from the file row's
Classification action in the collection source catalog, or over MCP with
`set_file_authority_tier`. The command updates `uploaded_file.authority_tier` and re-tiers
the file's ingested document in one transaction.

## Worked example: a policy through its lifecycle

A draft HR policy lands as a file upload at `draft`. A reviewer checks it and the operator
raises the source to `reviewed`. The board approves it and it becomes `approved`. The
signed version of the underlying agreement installs as `contractual_or_legal`. A
`search_knowledge` grant with `authority_floor = approved` returns the approved policy and
the contract, and excludes the earlier drafts in the same collection. Each citation shows
its tier, and the envelope reports the effective integrity of the answer.

Source: `src/lib/lattice/ordered-label.ts`, `src/lib/authority/tiers.ts`,
`src/lib/authority/sql.ts`, `src/lib/mcp/search-service.ts`,
`src/lib/mcp/tools/search-knowledge.ts`, `src/lib/source-catalog/feeds.ts`,
`src/lib/commands/sources.ts`, `src/lib/commands/uploaded-files.ts`,
`src/lib/services/runtime-policy.ts` (the operator floor).
