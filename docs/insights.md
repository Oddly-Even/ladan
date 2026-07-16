# Insights (knowledge-gap analytics)

Insights surfaces the recurring questions your knowledge base answers poorly, so you know what content to add or fix. It mines the questions assistants actually ask, clusters them into themes, and proposes an action for each. The operator page lives at `/insights`, with a tab strip switching between the gap clusters (Luckor) and the per-query log (Frågelogg, `/insights/queries`). The query log carries its own search input and tool filter, and the morning brief deep-links into it with the question text prefilled. The same data is reachable over the management MCP server.

## How it works

### 1. Signal capture

Signal capture is **opt-in and off by default**: no row is written until an operator turns on query tracking (`/settings`, Morgonbriefen's "Slå på spårning", or the `set_query_tracking` management op). The read path is fail-closed, so a config or database error never turns logging back on. See [Morning brief](./morning-brief.md#query-tracking-is-opt-in).

With tracking on, every knowledge-tool call records one `query_signal` row: `search_knowledge`, `overview`, `deep_research`, and uploaded-file `qa`. The row holds the caller's query, which knowledge space it hit, and the retrieval outcome the audit log does not carry: how many results came back, the top similarity score, the answer's groundedness (when [groundedness scoring](./rag-retrieval-modes.md#groundedness-scoring) is on), whether the call errored, and **which sources were returned** (document ids, titles, URLs, and scores, capped at `QUERY_SIGNAL_RETRIEVED_CAP`, default 20). The source record is the per-query input-to-output trail that supports the controller's documentation duty, see [Personal data](./personal-data.md).

The query text runs through the audit redactor before storage, so personnummer, emails, and token-shaped strings are stripped. Long all-lowercase hyphenated slugs (dataset filenames like `kolada-utbildning-och-arbetsliv-g2kpi113810.csv`) are exempt from the token heuristic so query texts stay readable; `sk-`-prefixed and mixed-case blobs are always stripped. The text is operator-internal and never leaves the deployment.

### 2. Mining

A daily `gap-mine` job on the `worker-eval` worker reads the new low-quality signals: zero hits, a weak top score, an error, or low groundedness. It clusters them PER knowledge space, in that space's embedding model, so questions from different collections never share a theme. Clustering is greedy by cosine similarity and merges into existing open clusters, so a recurring topic accumulates rather than fragmenting.

Rows with result `redirected` are never weak. A `search_knowledge` call over a scope that holds tabular datasets but no text content is guaranteed zero hits (dataset files are never chunked or embedded), so the tool answers with a pointer to the dataset tools (`list_datasets` / `query_dataset`) instead of "No matches." and records the signal as a routing correction. Without this, every dataset-backed space would mint phantom "content missing" gaps. Source: `classifyWeakSignal` in `src/lib/analytics/query-signal.ts`, `isTabularOnlyScope` in `src/lib/mcp/search-service.ts`.

Run a pass on demand (for testing, or a refresh after a burst of activity) with `bun run gaps:mine`.

Each fresh cluster is labeled by the helper-default completion model (set one on the **Providers** page): a short theme and a one-sentence suggested action. With no helper model configured, the cluster still records, labeled by its most common question.

The mining job's LLM cost is recorded under the `insights-embed` (clustering) and `insights-label` (labeling) call phases and rolls up as the `insights` feature in [cost tracking](./cost-tracking.md#cost-by-feature). Insights is an optional feature: an operator can turn it off (or cap its spend) from `/usage`, which makes a mining pass return immediately and record nothing.

After mining, the job prunes `query_signal` rows past `QUERY_SIGNAL_RETENTION_DAYS` (default 90). The miner only needs recent rows, so the table holds a fixed steady-state size regardless of traffic. This is also a privacy control: redacted query text does not accumulate forever.

### 3. Triage

Each cluster carries a status: **open**, **addressed** (you added or fixed content), or **dismissed** (not actionable). The `/insights` page lists clusters by question volume with their theme, suggested action, example questions, and the signal kinds that triggered them. Every operator role reads the page. Only admins change a cluster's status. Each status change lands an `admin.gap_cluster.update` audit row.

Opening a cluster's row reveals a detail drawer over the dimmed list. It is built for queue burndown: `J` / `K` step to the next/previous cluster in the current page without leaving the drawer, `E` marks the current cluster addressed and advances, `X` dismisses and advances, and `Esc` closes (the keys are printed on the footer buttons so they are discoverable). The drawer's example questions each deep-link into the query log filtered to that question.

The **query log** at `/insights/queries` (linked from the Insights header) lists the raw per-query rows newest first: redacted query text, tool, hit count, top score, groundedness, and outcome. Expanding a row shows the sources that were returned for that query. A `?q=` substring filter (used by the drawer's question links) narrows the log to matching query text, with a banner to clear it. Rows age out with the same retention window as the rest of the table.

### 4. Remediation

The suggested action on a cluster is prose. The remediation assistant turns it into concrete, applyable actions. From a cluster's detail drawer an admin clicks **Suggest a fix** (a billed helper-model call, rate-limited to roughly once a minute via the **Regenerate** control), and the helper-default completion model proposes a short set of fixes tailored to the gap, its space, and what is already installed:

- **Install source.** A curated [catalog](./source-catalog.md) feed/crawl preset whose topic fits the theme, into the gap's space (or another existing space). Best for zero-hit gaps where the content is simply missing.
- **Tune crawl.** Raise depth, widen scope, or shorten the refresh cadence on a crawl source already in the space, when content is too shallow or stale.
- **Enable rerank.** Turn on a registered reranker for the space's `search_knowledge`. Best for low-score gaps where the content exists but ranks weakly.
- **Create space.** Propose a new knowledge space when the theme is a domain no space serves.

The model only proposes. Every id it returns is re-resolved against source-of-truth before the operator sees it: catalog ids not in the catalog, crawl source ids not in the space, rerank ids not registered, and target slugs that do not exist are dropped, and crawl-tune values are clamped to their ranges. The drawer presents the highest-confidence fix as a **recommended** primary button (usually one that targets the gap's existing space, e.g. "Add source to …") with the remaining fixes as `or` alternatives. Clicking any one applies that single action; this is the panel's only primary control, so the footer's status buttons stay secondary and a fix is never confused with bare "mark addressed". (Over MCP, `apply_gap_remediation` still applies a whole chosen set at once.)

Applying composes the existing audited commands, so each change carries its own row (`admin.crawl_source.create`, `admin.crawl_source.update`, `admin.mcp_server.update`, `admin.collection.create`) under one `admin.gap_cluster.remediate` row that records the chosen action set. On apply the cluster is marked addressed.

Each applied fix is recorded on the cluster as a resolution trail (what was applied, to which space, and when). The drawer shows that trail so a returning operator sees the gap was acted on, and the list badges the cluster with the applied count. Applying more fixes appends to the trail.

## Over MCP

The [management MCP server](./management-mcp.md) exposes the same surface:

- `list_gaps` reads the clusters, optionally filtered by status or collection.
- `update_gap_status` sets a cluster's status (admin authority).
- `suggest_gap_remediation` returns the hydrated actions for one cluster (read-only).
- `apply_gap_remediation` applies the chosen actions and marks the gap addressed.

The `/fix` (`/åtgärda`) prompt recipe drives the flow from chat: list the gaps, suggest actions for the highest-impact one, and apply on approval. In a strict-mode admin chat, each composed mutation elicits its own confirmation.

## Space-topic mining

The insights machinery also powers the **space topic map**: a background job that clusters each knowledge space's document vectors (averaged per document from the Tier-2 embedding tables) with spherical k-means, splits oversized clusters one level down, and labels every cluster in Swedish and English with one helper-model call from the most central documents' titles. The result is 5–100 `space_topic` rows per space — the drillable "Ämnen" tab on the collection page and the topic altitude in the Flöde lens. See [Operator console IA](./operator-console.md).

It runs daily on the `worker-eval` worker plus a debounced per-collection re-mine after content changes, and skips any space whose ready-document set is unchanged. Spaces under 8 documents get no topics. Labeling cost is recorded under the `topic-label` call phase and rolls up into the same `insights` feature bucket, toggle, and cap as gap mining. With no helper model configured, topics still record, labeled by their most central document title.

## Configuration

- `QUERY_SIGNAL_RETENTION_DAYS` (default 90) bounds how long signals are kept. See [Configuration](./configuration.md).
- The labeling model is the helper-default completion model, shared with other platform helper prompts. No separate setting.

Source: `src/lib/analytics/query-signal.ts` (capture), `src/lib/analytics/gap-mine.ts` (mining + retention), `src/lib/analytics/gap-clusters.ts` (read/update), `src/lib/commands/insights.ts` (command layer), `src/lib/commands/gap-remediation.ts` + `src/lib/schemas/gap-remediation.ts` (remediation), `src/app/[locale]/(app)/insights/**` (operator page), the `gap-mine` + `topic-mine` jobs in `src/workers/start/eval.ts`, and `src/lib/topics/**` (topic mining + reads).
