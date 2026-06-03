# Evaluation harness

The **evaluation harness** lets an operator regression-proof retrieval quality. You author golden Q&A sets per Collection, run them against one or two retrieval configs (A/B), and read deterministic positional metrics (P@1, MRR, nDCG) plus an optional LLM-judge faithfulness score — so you can prove a config, model, or content change improved retrieval (or didn't regress it) before shipping. The harness calls the same `searchKnowledge` path the live MCP tools use, but directly, keeping the full ranked `SearchHit[]` the tool wire format discards.

It lives at `/evaluations` in the operator UI (admin-only). For the retrieval strategies it scores, see [RAG retrieval modes](./rag-retrieval-modes.md); for the cost model, see [Observability](./observability.md).

## Eval sets and questions

An **eval set** targets exactly one Collection and fixes a **match grain** at creation:

| Grain      | Expected ids are…              | When to use                                                                          |
| ---------- | ------------------------------ | ------------------------------------------------------------------------------------ |
| `document` | `source_document.id` / file id | Default. Survives re-indexing and re-embedding. Curate "which page should appear".   |
| `chunk`    | `chunk.id`                     | Scores the exact passage. Precise, but chunk ids change when content is re-embedded. |

A **question** is a query plus the **expected sources** it should retrieve. You pick those interactively: type a lookup (pre-filled with the question, but freely editable so you can surface a source the test query itself misses), run it against the Collection, and tick the relevant hits — the UI stores the grain-resolved ids and never shows raw UUIDs. A collapsed "Advanced — paste ids" disclosure remains for scripted ids. Each question also keeps a human-readable mirror (`expectedSources`) so the list shows titles, not ids.

Source: `src/lib/eval/store.ts`, `src/lib/eval/preview.ts`.

## Running an eval (A/B)

A **run** scores a set against **config A**, and optionally a **config B** for an A/B comparison. A config is the retrieval knobs an operator tunes on a `search_knowledge` tool:

- `mode` — `precise` (chunk-level snippets) or `broad` (full-page expansion).
- `top_k` — result depth the metrics are reported at.
- optional `rerank` model and page-type filter.

Each run is a BullMQ job on the `eval` queue (one worker, `EVAL_WORKER_CONCURRENCY`, default 1). Status walks `queued → running → completed` (or `failed` / `cancelled`); a `eval_run_one_active_per_set` index allows only one in-flight run per set. The set's **Runs** tab shows a live progress banner while a run executes; the run page shows a per-question results table (one row per question × variant) plus a summary card with the mean metrics and — for A/B — the Δ (B − A) per metric.

Source: `src/lib/eval/run-eval.ts`, `src/workers/eval.ts`.

## Metrics

Positional metrics are **deterministic** (computed in TypeScript against the question's expected ids — no LLM). Each retrieved hit is collapsed to one match id by the set's grain (`document` → `sourceDocumentId ?? sourceId`; `chunk` → `chunkId`).

| Metric   | Meaning                                                                                                                                    |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **P@1**  | Precision@1 — share of questions whose top-ranked hit was an expected source. `1.00` = #1 always relevant.                                 |
| **MRR**  | Mean Reciprocal Rank — average of `1/rank` of the first expected source. `1.00` = always #1; `0.50` = #2 on average.                       |
| **nDCG** | Normalized Discounted Cumulative Gain — overall ranking quality 0–1 that rewards placing expected sources higher. `1.00` = ideal ordering. |

Each result row stores the full ranked `SearchHit[]`, so a corrected golden set can be re-scored without re-running. The run page exposes a short explanation popover on each metric label.

Source: `src/lib/eval/metrics.ts`.

## LLM judge (optional)

A run can layer an **LLM-as-judge** on top of the positional metrics. Pick a completion model when starting the run; for each question the judge reads the retrieved passages and grades **faithfulness** on 0–1 — how well those passages actually answer the question — with a one-sentence reasoning. This is independent of the expected-source metrics: it measures whether the retrieved text is a usable answer, not whether it matched a curated id.

- Every judge call is recorded as a `usage_event` with phase `eval-score-faithfulness`, so its cost is attributed to the run.
- **Fail-open:** a judge timeout or error never fails the run. The positional metrics still stand; the verdict cell shows the error, and the run flags how many judge calls failed. The per-call ceiling is `EVAL_JUDGE_TIMEOUT_MS` (default `120000` ms) — raise it for a slow self-hosted model, lower it for a fast hosted one.
- On the run page, each question's verdict opens in a popover (score badge + full reasoning); the summary card shows the mean judge score.

Source: `src/lib/eval/judge.ts`.

## Cancellation and resilience

A queued or running run can be cancelled from the live banner. Cancellation is cooperative: a queued run is dropped from the queue, and a running run is flagged so the worker stops at the next question boundary (the judge's own timeout bounds the current one).

If the eval worker crashes or is redeployed mid-run, the run is reclaimed by the deployment **refresh sweep** (runs every minute on the crawl worker): any `queued`/`running` run with no live BullMQ job is marked `failed` and audited (`admin.eval_run.orphan-recovered`), so the set is never permanently blocked by the active-run index.

Source: `src/lib/eval/cancel-run.ts`, `src/lib/eval/orphans.ts`.

## Cost

Every LLM call an eval run makes — query embeddings, optional rerank, and the judge — is attributed to the run via `usage_event.eval_run_id`. The run page header and the runs list show the summed cost in the model's native currency, formatted like every other cost surface. See [Observability](./observability.md) for the underlying cost model.

## Authorization and audit

The whole surface is **admin-only** (the `Evaluation` RBAC subject; editors and viewers get no access). Every mutation is written to the hash-chained audit log under `admin.eval_set.*`, `admin.eval_question.*`, and `admin.eval_run.start` / `.cancel`. See [Integrations, authentication, and roles](./integrations.md).

## Worker and configuration

The `eval` worker (queue `eval`) executes runs; it is part of the `worker-all` role and runs standalone as `worker-eval`. See [Production deployment](./deploy.md) for worker roles and [Scaling](./scaling.md) for the queue profile.

| Variable                  | Default  | Purpose                                                                                                       |
| ------------------------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| `EVAL_WORKER_CONCURRENCY` | `1`      | Eval jobs run in parallel per worker. Keep `1` — runs are operator-triggered and LLM/embedding-bound.         |
| `EVAL_JUDGE_TIMEOUT_MS`   | `120000` | Per-call ceiling on the LLM judge. On timeout that question fails open (no score) and the run still finishes. |
