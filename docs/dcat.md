# DCAT publishing and harvesting

Ladan speaks the Swedish/EU open-data standards in both directions. An endpoint publishes its files as a **DCAT-AP-SE 3.0.1 catalog** plus a **DCAT-AP Feeds** change stream. A crawl source harvests external DCAT catalogs and feeds into a knowledge space. Two Ladan instances chain: what one publishes, the other mirrors incrementally.

## The files surface

Both directions hang off one abstraction: a template's **files provider** (`McpTemplate.files`). A template that declares one exposes a virtual filesystem of files for its endpoints. No template is special-cased downstream.

- `knowledge` (and `feeds`, `open-eplatform`): the collections' ready documents, mapped to paths the same way the collection browse UI does (`<collection>/<host>/<page>.md`), plus collection-owned uploaded files under `<collection>/files/<name>`. Dataset pulls (SCB, Kolada, Socialstyrelsen) appear here automatically.
- `management`: generated exports (`exports/users.csv`, `exports/settings.json`).

Push and manual-upload documents are not part of the files surface in v1.

## Publishing (producer)

Enable DCAT on an endpoint from its detail page (or the `set_mcp_server_dcat` management op). The config holds the catalog title, description, and publisher (name plus EU NAL publisher type). Three routes open up:

| Route                       | Serves                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------ |
| `/dcat/{slug}/catalog`      | DCAT-AP-SE snapshot. RDF/XML by default, Turtle via `Accept` or `?format=turtle`. ETag plus 304. |
| `/dcat/{slug}/feed`         | DCAT-AP Feeds (LDES) change stream, `application/trig`. Pages chain at `/feed/page/{n}`.         |
| `/dcat/{slug}/files/{path}` | Distribution downloads.                                                                          |

The RDF maps hierarchically: endpoint = `dcat:Catalog`, each data source = `dcat:DatasetSeries`, each file = `dcat:Dataset` (linked `dcat:inSeries`) with one `dcat:Distribution` pointing at the download route. The catalog license is fixed to CC0, which DCAT-AP-SE mandates. All IRIs are absolute under `PUBLIC_BASE_URL` and no primary entity is a blank node, per the dataportal.se harvesting rules.

Auth follows the endpoint's `authMode`, exactly like `/mcp/{slug}`. dataportal.se's harvester sends no credentials, so a portal-facing endpoint must use `none`. An `api_key` endpoint serves authenticated consumers, such as another Ladan.

Registering at dataportal.se: validate the catalog output in DIGG's sandbox (`https://sandbox.admin.dataportal.se/toolkit/cataloge`), then register `/dcat/{slug}/catalog` as skördningskälla at `admin.dataportal.se`. Do not register an endpoint whose collections hold thousands of crawled pages. Every file becomes one dataset in the portal listing. Dataset-shaped content (pulled CSV files, curated documents) is what belongs there.

### The change feed

The feed is an LDES stream of Activity Streams events (`as:Create`, `as:Update`, `as:Delete`) with each entity's current description in a named graph, retained per the `ldes:LatestVersionSubset` policy (latest event per entity, deletes stay as tombstones). Events come from the `dcat_change` table, written by the content write paths (crawl persist, uploads, deletes, prunes) and backfilled when DCAT is enabled. Management endpoints have no changelog, so their feed synthesizes hash-keyed update members from the current files.

DCAT-AP Feeds is a SEMIC **living standard, still draft**. The routes send `x-spec-status: dcat-ap-feeds-draft` and the spec-shaped code stays isolated under `src/lib/dcat/feed/`.

Known v1 gaps: deleting a whole collection bypasses the changelog (the catalog snapshot stays correct, the feed misses those tombstones). Tombstones of a deleted collection drop out of the feed once the collection row is gone. JSON-LD serialization is not offered (TriG satisfies the spec). MCP `resources/list` projection of the same files surface is a planned follow-up.

## Harvesting (consumer)

Add a source with type **DCAT catalog** in the add-source dialog (crawl type `dcat` over REST and the management `create_source` op). The URL is either a catalog snapshot (RDF/XML or Turtle) or a DCAT-AP Feeds stream. The kind is auto-detected on first run and cached. The dialog probes the URL and shows the stream kind plus dataset count before you create the source.

Per `dcat:Dataset`, the runner renders a deterministic markdown record (title, description, publisher, keywords, distribution list) and persists it as a `feed_entry` document with `metadata.provider = "dcat"`. dcterms dates land on the normalized date columns. Distributions with a `dcat:downloadURL` flow through the linked-file pipeline: documents (PDF and others) index as `file` documents attached to the dataset, tabular files (CSV/XLSX) become collection-owned dataset files when `index_linked_datasets` is on. Both toggles default on for dcat sources.

Sync semantics per kind:

- **Snapshot**: conditional GET against the stored ETag. A 304 ends the run untouched. A full fetch is authoritative, so datasets missing from it are pruned together with their distribution files.
- **Feed**: the runner walks the `tree:view`/`tree:relation` pages, applies the newest event per entity past the stored cursor, and removes tombstoned datasets. Nothing is ever pruned for absence. Replays converge because application is content-hash based.

Generic versioned-object LDES streams (a `ldes:versionOfPath` other than `as:object`) are detected and rejected with a clear error. Protected sources authenticate with HTTP Basic (the standard source fields) or a bearer token (`crawl_source.http_auth_bearer_encrypted`, stored AES-GCM encrypted).

Sync state (stream kind, ETag, feed cursor, last success/error, counts) lives in `crawl_source.dcat_state`.

Source: `src/lib/dcat/`, `src/lib/dcat/files/`, `src/lib/dcat/consumer/`, `src/app/dcat/[slug]/`, `src/lib/dcat/changelog.ts`, `src/lib/indexer/process-run.ts`, `src/lib/commands/mcp-servers.ts`, `tests/integration/dcat-round-trip.test.ts`
