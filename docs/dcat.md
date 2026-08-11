# DCAT publishing and harvesting

Ladan speaks the Swedish/EU open-data standards in both directions. An endpoint publishes its files as a **DCAT-AP-SE 3.0.1 catalog** plus a **DCAT-AP Feeds** change stream. A crawl source harvests external DCAT catalogs and feeds into a knowledge space. Two Ladan instances chain: what one publishes, the other mirrors incrementally.

## The files surface

Both directions hang off one abstraction: a template's **files provider** (`McpTemplate.files`). A template that declares one exposes a virtual filesystem of files for its endpoints. No template is special-cased downstream.

- `knowledge` (and `feeds`, `open-eplatform`): the collections' ready documents, mapped to paths the same way the collection browse UI does (`<collection>/<host>/<page>.md`), plus collection-owned uploaded files under `<collection>/files/<name>`. Dataset pulls (SCB, Kolada, Socialstyrelsen) appear here automatically.
- Curated (OKF) documents are included, under `<collection>/curated/<source-slug>/<concept-id>.md`. The source slug is part of the path because a collection may hold several curated sources sharing concept ids. The download serves the document's markdown (masked variant, like every external read). See `docs/curated-knowledge.md`.
- `management`: generated exports (`exports/users.csv`, `exports/settings.json`).

Push and manual-upload documents are not part of the files surface in v1.

## Publishing (producer)

The primary publishing surface is a **service**: enable DCAT with the `set_service_dcat` management op and `/dcat/{serviceSlug}/…` serves the declared knowledge spaces. Access follows the service's channels: anonymous harvesting (what dataportal.se needs) requires a live public (`none`-credential) channel — whose publish gate already guarantees public-only content sensitivity — otherwise a bearer that IS one of the service's channel grants is required, with its ceiling clamping the collection set. Services resolve before legacy endpoint rows on the `/dcat/{slug}` path; the management system mount keeps its own files surface (config on the instance settings).

DCAT can also still be enabled on a legacy configured endpoint from its detail page (or the `set_mcp_server_dcat` management op). The config — shared by both surfaces — holds the catalog title, description, and publisher (name plus EU NAL publisher type). Three routes open up:

| Route                       | Serves                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------ |
| `/dcat/{slug}/catalog`      | DCAT-AP-SE snapshot. RDF/XML by default, Turtle via `Accept` or `?format=turtle`. ETag plus 304. |
| `/dcat/{slug}/feed`         | DCAT-AP Feeds (LDES) change stream, `application/trig`. Pages chain at `/feed/page/{n}`.         |
| `/dcat/{slug}/files/{path}` | Distribution downloads.                                                                          |

The RDF maps hierarchically: endpoint = `dcat:Catalog`, each data source = `dcat:DatasetSeries`, each file = `dcat:Dataset` (linked `dcat:inSeries`) with one `dcat:Distribution` pointing at the download route. The catalog license is fixed to CC0, which DCAT-AP-SE mandates. All IRIs are absolute under `PUBLIC_BASE_URL` and no primary entity is a blank node, per the dataportal.se harvesting rules.

Auth follows the endpoint's `authMode`, exactly like `/mcp/{slug}`. dataportal.se's harvester sends no credentials, so a portal-facing endpoint must use `none`. An `api_key` endpoint serves authenticated consumers, such as another Ladan.

Registering at dataportal.se: validate the catalog output in DIGG's sandbox (`https://sandbox.admin.dataportal.se/toolkit/cataloge`), then register `/dcat/{slug}/catalog` as skördningskälla at `admin.dataportal.se`. Do not register an endpoint whose collections hold thousands of crawled pages. Every file becomes one dataset in the portal listing. Dataset-shaped content (pulled CSV files, curated documents) is what belongs there.

### The change feed

The feed is an LDES stream of Activity Streams events (`as:Create`, `as:Update`, `as:Delete`) with each entity's current description in a named graph, retained per the `ldes:LatestVersionSubset` policy (latest event per entity, deletes stay as tombstones). Events come from the `dcat_change` table, written by the content write paths (crawl persist, uploads, deletes, prunes, curated edits) and backfilled when DCAT is enabled. Management endpoints have no changelog, so their feed synthesizes hash-keyed update members from the current files. Renaming a curated document moves its dataset to the new path and emits an `as:Delete` tombstone at the old path (keyed by a deterministic, path-derived synthetic entity id, since the document's own row keeps its id and moves to the new path).

DCAT-AP Feeds is a SEMIC **living standard, still draft**. The routes send `x-spec-status: dcat-ap-feeds-draft` and the spec-shaped code stays isolated under `src/lib/dcat/feed/`.

Known v1 gaps: deleting a whole collection bypasses the changelog (the catalog snapshot stays correct, the feed misses those tombstones). Tombstones of a deleted collection drop out of the feed once the collection row is gone. JSON-LD serialization is not offered (TriG satisfies the spec). MCP `resources/list` projection of the same files surface is a planned follow-up.

## Harvesting (consumer)

Add a source with type **DCAT catalog** in the add-source dialog (crawl type `dcat` over REST and the management `create_source` op). The URL is either a catalog snapshot (RDF/XML or Turtle) or a DCAT-AP Feeds stream. The kind is auto-detected on first run and cached. The dialog probes the URL and shows the stream kind plus dataset count before you create the source.

Per `dcat:Dataset`, `dcat:DatasetSeries`, and `dcat:DataService`, the runner renders a deterministic markdown record (title, description, publisher, keywords, distribution list) and persists it as a `feed_entry` document with `metadata.provider = "dcat"`. dcterms dates land on the normalized date columns. Distributions with a `dcat:downloadURL` flow through the linked-file pipeline: documents (PDF and others) index as `file` documents attached to the dataset, tabular files (CSV/XLSX) become collection-owned dataset files when `index_linked_datasets` is on. Both toggles default on for dcat sources.

API metadata comes through: `dcterms:conformsTo` (OpenAPI docs and other specs) is captured on datasets and distributions, a distribution's `dcat:accessService` resolves to the service's `dcat:endpointURL` and `dcat:endpointDescription`, and a standalone `dcat:DataService` renders with its API root and documentation links. The rendered markdown carries these as `API:` and `API-dokumentation:` lines so retrieval surfaces them.

Sync semantics per kind:

- **Snapshot**: conditional GET against the stored ETag. A 304 ends the run untouched. A full fetch is authoritative, so datasets missing from it are pruned together with their distribution files.
- **Feed**: the runner walks the `tree:view`/`tree:relation` pages, applies the newest event per entity past the stored cursor, and removes tombstoned datasets. Nothing is ever pruned for absence. Replays converge because application is content-hash based.

Generic versioned-object LDES streams (a `ldes:versionOfPath` other than `as:object`) are detected and rejected with a clear error. Protected sources authenticate with HTTP Basic (the standard source fields) or a bearer token (`crawl_source.http_auth_bearer_encrypted`, stored AES-GCM encrypted).

Sync state (stream kind, ETag, feed cursor, last success/error, counts) lives in `crawl_source.dcat_state`.

## The dataportal.se browser

`/open-data/dataportal` (linked from the källkatalog on `/open-data`) searches Sveriges dataportal live: free text plus the portal's full filter set (organisation type, organisation, theme, format, license, update frequency, high-value datasets, access rights, national basic data, follows-specification, API, and series), with hit counts per facet value. The queries go through a server action to the portal's open EntryStore search API (`admin.dataportal.se/store/search`) at configuration time only. Ladan never proxies the portal on a serving path. Expanding a hit fetches the entry's full metadata export once and shows the distributions (download and access URLs) plus every RDF property on the entity.

Installing a hit creates a `dcat` crawl source pointed at the entry's EntryStore metadata export (`/store/{contextId}/metadata/{entryId}?recursive=dcat&format=text/turtle`). That URL is a valid single-dataset DCAT snapshot, so the standard consumer above harvests it unchanged, with linked files and datasets enabled. The target knowledge space defaults to an auto-minted per-publisher space. The source carries the `catalog:dataportal` provenance tag, and the browser marks already-installed hits by matching the derived metadata URL.

The EntryStore client lives in `src/lib/dcat/registry/`. It addresses RDF predicates through hashed Solr field names (`metadata.predicate.uri.<first-8-hex-of-md5(predicateIRI)>`). That naming is an EntryStore implementation detail rather than a documented contract, so the unit tests pin the hash function against field names captured from the live portal. `DATAPORTAL_BASE_URL` points the client (and the install flow) at another EntryStore registry.

Publisher facet values are bare organisation URIs. Kommun names resolve locally from the municipality registry via the embedded org number. Other organisations resolve through batched `resource:` lookups.

## The dataportal MCP template

The `dataportal` template materializes live-lookup tools against the same registry, with no collections:

- `search_dataportal`: free-text and filter search over datasets, APIs, and series, with the portal's full filter set (publisher, publisher type, theme, format, license, update frequency, HVD category, access rights, national basic data, follows-specification, APIs-only, series-only, and series membership via `in_series`). Vocabulary filters take EU NAL codes (`ENVI`, `ANNUAL`, `LocalAuthority`, `geospatial`) or full IRIs. Responses paginate with `limit` and `offset` and carry `total` and `has_more`. `include_facets` adds per-facet value counts under the current filters; every facet value round-trips into the matching filter input (publisher URIs labeled with names, access-right IRIs mapped to the enum codes, HVD IRIs labeled with their codes), and `total_values` makes the per-facet cap visible. Hits return every field the search API carries plus the ids the detail tool takes.
- `get_dataportal_dataset`: fetches one entry's DCAT export and returns it as structured JSON: distribution metadata (download URLs, API roots, API documentation links) plus every RDF property on the entity.
- `find_dataportal_organisations`: publisher lookup by name fragment or organisation number. Returns name, publisher URI, organisation number, and dataset count, count-ordered and paginated, for `search_dataportal`'s `publishers` filter.

The optional `publisherOrgNumber` parameter pins every search to one organisation. A pinned server omits `find_dataportal_organisations`, since the pin overrides the filter it feeds. All tools sit in the `dataportal` capability bundle, so a grant opts in explicitly.

Source: `src/lib/dcat/`, `src/lib/dcat/files/`, `src/lib/dcat/consumer/`, `src/lib/dcat/registry/`, `src/app/dcat/[slug]/`, `src/app/[locale]/(app)/open-data/dataportal/`, `src/lib/dcat/changelog.ts`, `src/lib/indexer/process-run.ts`, `src/lib/commands/source-catalog.ts`, `src/lib/mcp/tools/dataportal.ts`, `src/mcp-templates/dataportal.ts`, `tests/integration/dcat-round-trip.test.ts`
