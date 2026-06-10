# Insights (knowledge-gap analytics)

Insights surfaces the recurring questions your knowledge base answers poorly, so you know what content to add or fix. It mines the questions assistants actually ask, clusters them into themes, and proposes an action for each. The operator page lives at `/insights`. The same data is reachable over the management MCP server.

## How it works

### 1. Signal capture

Every knowledge-tool call records one `query_signal` row: `search_knowledge`, `overview`, `deep_research`, and uploaded-file `qa`. The row holds the caller's query, which knowledge space it hit, and the retrieval outcome the audit log does not carry: how many results came back, the top similarity score, the answer's groundedness (when [groundedness scoring](./rag-retrieval-modes.md#groundedness-scoring) is on), whether the call errored, and **which sources were returned** (document ids, titles, URLs, and scores, capped at `QUERY_SIGNAL_RETRIEVED_CAP`, default 20). The source record is the per-query input-to-output trail that supports the controller's documentation duty, see [Personal data](./personal-data.md).

The query text runs through the audit redactor before storage, so personnummer, emails, and token-shaped strings are stripped. The text is operator-internal and never leaves the deployment.

### 2. Mining

A daily `gap-mine` job on the `worker-eval` worker reads the new low-quality signals: zero hits, a weak top score, an error, or low groundedness. It clusters them PER knowledge space, in that space's embedding model, so questions from different collections never share a theme. Clustering is greedy by cosine similarity and merges into existing open clusters, so a recurring topic accumulates rather than fragmenting.

Run a pass on demand (for testing, or a refresh after a burst of activity) with `bun run gaps:mine`.

Each fresh cluster is labeled by the helper-default completion model (set one on the **Providers** page): a short theme and a one-sentence suggested action. With no helper model configured, the cluster still records, labeled by its most common question.

After mining, the job prunes `query_signal` rows past `QUERY_SIGNAL_RETENTION_DAYS` (default 90). The miner only needs recent rows, so the table holds a fixed steady-state size regardless of traffic. This is also a privacy control: redacted query text does not accumulate forever.

### 3. Triage

Each cluster carries a status: **open**, **addressed** (you added or fixed content), or **dismissed** (not actionable). The `/insights` page lists clusters by question volume with their theme, suggested action, example questions, and the signal kinds that triggered them. Every operator role reads the page. Only admins change a cluster's status. Each status change lands an `admin.gap_cluster.update` audit row.

The **query log** at `/insights/queries` (linked from the Insights header) lists the raw per-query rows newest first: redacted query text, tool, hit count, top score, groundedness, and outcome. Expanding a row shows the sources that were returned for that query. Rows age out with the same retention window as the rest of the table.

## Over MCP

The [management MCP server](./management-mcp.md) exposes the same surface:

- `list_gaps` reads the clusters, optionally filtered by status or collection.
- `update_gap_status` sets a cluster's status (admin authority).

## Configuration

- `QUERY_SIGNAL_RETENTION_DAYS` (default 90) bounds how long signals are kept. See [Configuration](./configuration.md).
- The labeling model is the helper-default completion model, shared with other platform helper prompts. No separate setting.

Source: `src/lib/analytics/query-signal.ts` (capture), `src/lib/analytics/gap-mine.ts` (mining + retention), `src/lib/analytics/gap-clusters.ts` (read/update), `src/lib/commands/insights.ts` (command layer), `src/app/[locale]/(app)/insights/**` (operator page), and the `gap-mine` job in `src/workers/start/eval.ts`.
