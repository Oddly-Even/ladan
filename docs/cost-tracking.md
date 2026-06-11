# Model cost tracking and cost caps

Ladan records every LLM provider call (embedding, chat completion, rerank, transcription) as one row in the `usage_event` ledger, priced at insert time from the rates registered on the model. This doc covers the operator-facing cost surfaces built on that ledger and the rolling 30-day cost caps. For the hosting-footprint layer (database and object-storage bytes), see [Storage metering](./storage-metering.md).

Source: `src/lib/usage/`, `src/lib/commands/cost-caps.ts`, `src/app/[locale]/(app)/usage/`.

## What spend means

- Cost is computed when the call happens, against the price columns on the model row at that moment. Historical rows stay correct after a price change.
- Currency is a label, not a conversion key. Ladan never sums across currencies. Every rollup groups by currency, and every surface shows one amount per currency. A deployment with models priced in both SEK and EUR sees both figures side by side on every line.
- Calls on models with no registered price are recorded with NULL cost. They appear as an "unpriced calls" count and never count toward totals or caps. Register prices under Providers to make spend visible.

## Surfaces

- **Dashboard, "Costs (30 days)"**: deployment-wide total for the trailing 30 days (one amount per currency) plus a per-kind breakdown (embedding, chat, transcription, rerank). Shows cap usage per scope and a Blocked badge when any cap is hit. Visible to operators with `read Usage`.
- **`/usage`, "Cost (last 30 days)"**: spend per scope with cap editing for `manage Usage` operators.
- **Management MCP**: `list_cost_caps`, `set_cost_cap`, `delete_cost_cap`.
- Collection and MCP-server detail pages keep their scoped 30-day usage tables.

## Cost caps

A cap is a hard budget brake over a **rolling 30-day window**. One cap per (scope, currency) pair, so a deployment with models priced in several currencies sets one cap per currency under the same scope:

| Scope                                                | What it gates                      |
| ---------------------------------------------------- | ---------------------------------- |
| `total`                                              | every LLM call, regardless of kind |
| `embedding`, `completion`, `rerank`, `transcription` | calls of that model kind only      |

Each cap declares an amount in its currency. Only spend recorded in that currency counts toward it, and a scope is blocked when ANY of its enabled caps (or any total cap) is exhausted. Spend in a currency with no cap and unpriced calls surface in the UI but never count.

### What happens at the cap

Enforcement is pre-flight: the guard (`assertCostCapAllows` in `src/lib/usage/cost-caps.ts`) runs before the provider call at every choke point.

- **Chat completions** (qa, overview, research, chat routes, helpers): the call fails with a self-explanatory error. MCP clients see it as a tool error.
- **Embeddings**: search and qa query embedding fail with the same error. Background embed jobs (crawl, file ingest, push, migrate) fail into the queue and appear in the dashboard processing panel. After raising the cap, re-run them with the existing retry action.
- **Rerank**: degrades silently to dense result order. Search keeps working, the quality boost pauses.
- **Transcription**: the `transcribe` tool refuses to start the billed job. A queued job that hits the cap marks the file failed without burning retries. Calling `transcribe` again after raising the cap restarts it.

The UI warns at 80 percent of a cap and shows a Blocked state at 100 percent.

### Enforcement is approximate

Each process caches the trailing-30-day spend for about 30 seconds, with a warm-cache bump on every recorded call. A burst can land a few calls past the boundary before the cap trips. The cap is a budget brake, not a billing invariant. Spend "frees up" gradually as old days roll out of the window.

A broken cap check never blocks calls: the guard fails open, matching the usage recorder's posture.

### Operations notes

- Disabling a cap keeps the row and its configuration but blocks nothing.
- Cap edits take effect immediately in the process that made them and within the cache TTL elsewhere (web and each worker hold separate caches).
- Cap changes are audited as `admin.cost_cap.upsert` and `admin.cost_cap.delete`.
