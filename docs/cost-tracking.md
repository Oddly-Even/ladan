# Model cost tracking and cost caps

Ladan records every LLM provider call (embedding, chat completion, rerank, transcription) as one row in the `usage_event` ledger, priced at insert time from the rates registered on the model. This doc covers the operator-facing cost surfaces built on that ledger and the rolling 30-day cost caps. For the hosting-footprint layer (database and object-storage bytes), see [Storage metering](./storage-metering.md).

Source: `src/lib/usage/`, `src/lib/commands/cost-caps.ts`, `src/app/[locale]/(app)/costs/`.

## What spend means

- Cost is computed when the call happens, against the price columns on the model row at that moment. Historical rows stay correct after a price change.
- Currency is a label, not a conversion key. Ladan never sums across currencies. Every rollup groups by currency, and every surface shows one amount per currency. A deployment with models priced in both SEK and EUR sees both figures side by side on every line.
- Calls on models with no registered price are recorded with NULL cost. They appear as an "unpriced calls" count and never count toward totals or caps. Register prices under Providers to make spend visible.

## Reporting window

Two windows are in play, and they answer different questions. The split lives in `src/lib/usage/period.ts`.

- **Spend figures** (the dashboard cost card, the `/costs` KPIs, the by-feature and by-grant sections) report over a **calendar month** by default, with a previous-month comparison. This is the number an operator reconciles against a budget or an invoice. A period switch on `/costs` (URL `?period=rolling`) flips the spend surfaces to a trailing rolling-30-day window for an at-a-glance burn rate. Month boundaries are resolved in a single reporting timezone (`REPORTING_TIME_ZONE`, default `Europe/Stockholm`).
- **Cost caps** are always a **rolling 30-day window**, independent of the chosen period. A calendar-reset cap could be blown twice across a month boundary, so enforcement stays rolling. The cap-and-scope table and the cost-by-access table on `/costs` are always rolling-30-day for the same reason.

## Surfaces

- **Dashboard cost card**: deployment-wide total for the current calendar month (one amount per currency) with a previous-month delta, plus a per-kind breakdown (embedding, chat, transcription, rerank). Shows cap usage per scope and a Blocked badge when any cap is hit. Visible to operators with `read Usage`.
- **`/costs` KPIs**: total (with the month-over-month delta), one-time (capex), ongoing (opex), and top feature, over the selected period.
- **`/costs`, "Cost & cap by scope"**: spend per model-kind scope with cap editing for `manage Usage` operators. Always rolling-30-day so it lines up with the caps.
- **`/costs`, "Cost by feature"**: spend grouped by the internal feature that incurred it (see below) over the selected period, with a one-time vs ongoing (capex vs opex) split, plus an on/off toggle and an optional cap on each of the four optional features. Cap progress stays rolling-30-day.
- **`/costs`, "Cost by access"**: rolling-30-day cost per credential (`api_key`), with a `YTA` (surface · grant) column and a share-of-total bar. Everything not attributed to a grant (indexing, evaluations, internal jobs) folds into a synthetic **Intern · drift** row so the section sums to the deployment total. Grant rows link to the credential on `/api-keys`; the lever is the grant's own model and cap config there.
- **`/costs`, Export CSV**: downloads the three breakdown tables for the selected period as one CSV (`kostnader-<period>.csv`). Amounts stay per-currency, dot-decimal so any spreadsheet parses them.
- **Management MCP**: `list_cost_caps`, `set_cost_cap`, `delete_cost_cap`, `list_feature_settings`, `set_feature_setting`.
- Collection and MCP-server detail pages keep their scoped rolling-30-day usage tables.

## Cost by feature

Every `usage_event` row carries a `call_phase` (the closed enum in `src/lib/usage/types.ts`). Phases are folded into operator-facing **features** by the pure mapping in `src/lib/usage/features.ts`, so spend can be sliced by what the AI was doing rather than only by model kind.

| Feature           | Capex/opex | What it covers                                                                          | Toggleable |
| ----------------- | ---------- | --------------------------------------------------------------------------------------- | ---------- |
| `indexing`        | capex      | Building the corpus: crawl/file/push/migrate embeddings, file transcription             | no         |
| `retrieval`       | opex       | End-user serving: search, qa, summarize, overview, deep-research, rerank, endpoint chat | no         |
| `operator-assist` | opex       | The ✨ helper drafts, the space-setup and gap-remediation assistants                    | yes        |
| `insights`        | opex       | The daily gap-mining job (clustering embeddings + cluster labeling)                     | yes        |
| `evaluations`     | opex       | Eval-run judges (faithfulness + answer quality)                                         | no         |
| `playground`      | opex       | The operator MCP-testing sandbox chat                                                   | yes        |
| `groundedness`    | opex       | Optional per-answer verification on qa/overview/deep-research                           | yes        |

Capex is the one-time `indexing` feature; opex is everything else. Grant attribution (`api_key_id` on `usage_event`) is set on serving paths only (MCP wire + completion-endpoint chat); indexing, insights, eval, helper, and playground rows carry no grant.

## Pre-ingest cost preview

Source: `src/lib/usage/ingest-estimate.ts`, `src/app/actions/ingest-estimate.ts`.

The source-creation surfaces show an estimated indexing cost before the operator commits. The crawl dialog appends estimate rows to the probe result (projected text volume and a cost range). The file-upload step shows a per-type table (count, size, estimated cost) over the queued batch. The service builder's review step shows the recorded indexing spend for the service's knowledge spaces.

Estimates prefer the deployment's own history: cost per crawled page from `crawl-embed`/`crawl-file-embed` events against `crawl_run.pages_count`, and per-mime cost per byte from `file-ingest-embed` events against `uploaded_file.size_bytes`, over a rolling 30 days. With too little history the estimator projects tokens from per-mime text-yield bands and prices them against the target collection's embedding models (or the default model when no collection is decided yet).

Rules the estimator never breaks:

- The answer is always a range, never a point. Content variance is real.
- No priced path means no number. Unpriced models with no priced history yield a text-volume estimate and a "set a price" hint, never a guess.
- Costs are never summed across currencies.
- Tabular files (CSV/XLSX) ingest as queryable datasets, not chunks, and carry no embedding cost in the table.
- The preview is informational. It warns when the high end reaches remaining `embedding` or `total` cap headroom, but enforcement stays in the pre-flight guard at spend time.

## Feature toggles

The four optional features can be turned off when their cost is too high, without touching env or config. A toggle lives in the `feature_setting` table (one row per feature; a missing row means on). Disabling a feature stops it from making any LLM call:

- **operator-assist**: the helper generators return their existing "not available" shape; the ✨ buttons no-op.
- **insights**: the gap-mining pass returns immediately and records nothing.
- **groundedness**: the scorer is skipped and answers are returned without a groundedness score.
- **playground**: the playground chat route returns a disabled response (the management admin assistant is exempt and stays available).

Core `indexing`, `retrieval`, and `evaluations` are the product and have no toggle; control their cost with model choice and caps instead. Toggle changes are audited as `admin.feature_setting.set` and edited on `/costs` or via the `set_feature_setting` management op.

## Cost caps

A cap is a hard budget brake over a **rolling 30-day window**. One cap per (scope, currency) pair, so a deployment with models priced in several currencies sets one cap per currency under the same scope:

| Scope                                                                                       | What it gates                           |
| ------------------------------------------------------------------------------------------- | --------------------------------------- |
| `total`                                                                                     | every LLM call, regardless of kind      |
| `embedding`, `completion`, `rerank`, `transcription`                                        | calls of that model kind only           |
| `feature:operator-assist`, `feature:insights`, `feature:groundedness`, `feature:playground` | spend across that feature's call phases |

Each cap declares an amount in its currency. Only spend recorded in that currency counts toward it, and a scope is blocked when ANY of its caps (or any total cap) is exhausted. Every cap that exists enforces — there is no disabled-but-kept state; remove the cap to stop blocking. Spend in a currency with no cap and unpriced calls surface in the UI but never count. A `feature:*` cap auto-blocks the feature at its threshold, the same way model-kind caps work; it is the automatic counterpart to the manual feature toggle above. The feature spend rollup only runs when at least one `feature:*` cap exists.

Each cap also carries a **Warn at 80%** flag (default on, the `warn_at_80` column). It governs only the in-app warning, never enforcement: when a warn-enabled cap crosses 80% of its window, `/costs` shows a warning callout listing the affected scopes (and an escalated callout once any is at 100%).

### What happens at the cap

Enforcement is pre-flight: the guard (`assertCostCapAllows` in `src/lib/usage/cost-caps.ts`) runs before the provider call at every choke point.

- **Chat completions** (qa, overview, research, chat routes, helpers): the call fails with a self-explanatory error. MCP clients see it as a tool error.
- **Embeddings**: search and qa query embedding fail with the same error. Background embed jobs (crawl, file ingest, push, migrate) fail into the queue and appear in the dashboard processing panel. After raising the cap, re-run them with the existing retry action.
- **Rerank**: degrades silently to dense result order. Search keeps working, the quality boost pauses.
- **Transcription**: the `transcribe` tool refuses to start the billed job. A queued job that hits the cap marks the file failed without burning retries. Calling `transcribe` again after raising the cap restarts it.

The UI warns at 80 percent of a warn-enabled cap (a `/costs` callout) and shows a Blocked state at 100 percent.

### Enforcement is approximate

Each process caches the trailing-30-day spend for about 30 seconds, with a warm-cache bump on every recorded call. A burst can land a few calls past the boundary before the cap trips. The cap is a budget brake, not a billing invariant. Spend "frees up" gradually as old days roll out of the window.

A broken cap check never blocks calls: the guard fails open, matching the usage recorder's posture.

### Operations notes

- A cap that exists always enforces; remove it to stop blocking. The per-cap **Warn at 80%** flag toggles only the in-app warning callout, not enforcement.
- Cap edits take effect immediately in the process that made them and within the cache TTL elsewhere (web and each worker hold separate caches).
- Cap changes are audited as `admin.cost_cap.upsert` and `admin.cost_cap.delete`; feature toggles as `admin.feature_setting.set`.
- Feature toggles use the same short-TTL cache as caps, so a flip takes effect immediately in the process that made it and within the TTL in the workers.
- Insights spend is recorded under `insights-embed` and `insights-label`. It counts toward the `total`, `embedding`, and `completion` caps like any other call, and toward a `feature:insights` cap if one is set.
