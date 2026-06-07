# Evaluation harness

The **evaluation harness** lets an operator measure _what an integration actually gets_ — not a hypothetical retrieval config. You author golden Q&A sets over an embedding-model universe, then run them through a real **grant** or **endpoint**, driving the tool you pick. The harness resolves that arm to the exact config a live request would run (collections ∩ the grant's ceiling, capabilities, the endpoint's model bindings) and scores the result with the metric family appropriate to the tool — so you can prove a model, content, rerank, or access change improved quality (or didn't regress it) before shipping.

It lives at `/evaluations` in the operator UI (admin-only). For the retrieval strategies it scores, see [RAG retrieval modes](./rag-retrieval-modes.md); for grants and endpoints, see [MCP servers](./mcp-servers.md) and [Integrations](./integrations.md); for the cost model, see [Observability](./observability.md).

## The three axes

An eval answers: _"For my golden questions, how good is the answer a given grant gets — and does changing X improve it?"_ A run is sliced on three axes:

1. **Arm — what is under test.** Each arm names a source and resolves to a concrete tool config:
   - a **grant** (`{apiKeyId, mcpServerId}`) — collections ∩ the grant's collection ceiling, its capabilities, and the endpoint's model bindings. This is the deployable artifact: "evaluate the assistant's grant."
   - an **endpoint** (`{mcpServerId}`) — the raw universe with no grant narrowing: "is this universe good before I mint a grant."
   - Optional per-arm **overrides** (`mode`, `top_k`) tweak one knob without minting a throwaway endpoint.
2. **Tool — which strategy to drive.** `search_knowledge` (precise/broad), `deep_retrieve`, `overview`, or `deep_research`. The picker only offers tools the arm actually exposes — you can't eval a tool a grant's capabilities gate out (it mirrors production). The tool fixes the metric family.
3. **Metric family — selected automatically by the tool's output shape.** Hit-returning tools (`search_knowledge`, `deep_retrieve`) score positionally; synthesis tools (`overview`, `deep_research`) score their prose answer + citation grounding.

The runner reuses the live request-resolution seams (`resolveApiKeyCeiling`, the endpoint's tool-config materializer, the capability gate) rather than reimplementing them, so an eval can't drift from what a consumer is served.

Source: `src/lib/eval/resolve-arm.ts`, `src/lib/eval/arm-options.ts`.

## Eval sets and questions

An **eval set** is anchored to an **embedding model** — its universe is every collection on that model, the same scope any grant or endpoint on it can reach, so a set is reusable across arms. It fixes a **match grain** at creation:

| Grain      | Expected ids are…              | When to use                                                                          |
| ---------- | ------------------------------ | ------------------------------------------------------------------------------------ |
| `document` | `source_document.id` / file id | Default. Survives re-indexing and re-embedding. Curate "which page should appear".   |
| `chunk`    | `chunk.id`                     | Scores the exact passage. Precise, but chunk ids change when content is re-embedded. |

A **question** is a query plus the **expected sources** it should retrieve, with an optional **reference answer**. You pick expected sources interactively: type a lookup (pre-filled with the question, but freely editable so you can surface a source the test query itself misses), run it across the universe, and tick the relevant hits — the UI stores the grain-resolved id and the source URL, and never shows raw UUIDs. The optional reference answer is a gold answer the synthesis judge weights toward; leave it blank to judge on the answer and its citations alone. A collapsed "Advanced — paste ids" disclosure remains for scripted ids.

Source: `src/lib/eval/store.ts`, `src/lib/eval/preview.ts`.

## Running an eval (A/B)

A **run** scores a set against **arm A**, and optionally **arm B** for an A/B comparison. Because arms are independent, A/B can compare:

- the same grant before and after an endpoint binding change (point arm B at the updated endpoint),
- two different grants over the same questions,
- two tools (e.g. `search_knowledge` broad vs `overview`), or
- one tool under two overrides (precise vs broad, different `top_k`).

Each run is a BullMQ job on the `eval` queue (one worker, `EVAL_WORKER_CONCURRENCY`, default 1). Status walks `queued → running → completed` (or `failed` / `cancelled`); a `eval_run_one_active_per_set` index allows only one in-flight run per set. The set's **Runs** tab shows a live progress banner and a self-describing card per run (status + the tool(s) tested + the headline metric). The run page shows a per-question results table (one row per question × variant) plus summary cards — for a same-family A/B, the Δ (B − A) per metric.

Each arm is resolved once up front, so a bad arm (tool not exposed, empty collection ceiling, missing endpoint) fails the run cleanly with a clear message rather than mid-question.

Source: `src/lib/eval/run-eval.ts`, `src/workers/eval.ts`.

## Metrics

The metric family follows the arm's tool.

### Retrieval tools (`search_knowledge`, `deep_retrieve`)

Positional metrics are **deterministic** (computed in TypeScript against the question's expected ids — no LLM). Each retrieved hit is collapsed to one match id by the set's grain (`document` → `sourceDocumentId ?? sourceId`; `chunk` → `chunkId`).

| Metric   | Meaning                                                                                                                                    |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **P@1**  | Precision@1 — share of questions whose top-ranked hit was an expected source. `1.00` = #1 always relevant.                                 |
| **MRR**  | Mean Reciprocal Rank — average of `1/rank` of the first expected source. `1.00` = always #1; `0.50` = #2 on average.                       |
| **nDCG** | Normalized Discounted Cumulative Gain — overall ranking quality 0–1 that rewards placing expected sources higher. `1.00` = ideal ordering. |

Each result row stores the full ranked `SearchHit[]`, so a corrected golden set can be re-scored without re-running.

### Synthesis tools (`overview`, `deep_research`)

Positional metrics don't apply to prose. Synthesis arms score:

| Metric     | Meaning                                                                                                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Cite P** | Citation precision — of the sources the answer cited, the share that were expected sources, matched by normalized URL. `1.00` = every citation relevant.                       |
| **Cite R** | Citation recall — of the expected sources, the share the answer actually cited. `1.00` = grounded in all of them.                                                              |
| **Answer** | Answer-quality judge 0–1 — how correct, complete, and grounded the generated answer is (weighted toward the reference answer when set). Present only when a judge is selected. |

Citation grounding is deterministic (URL overlap), so it stands without a judge; the answer score is the optional LLM layer. Each result row stores the prose answer and its citations.

Source: `src/lib/eval/metrics.ts`.

## LLM judge (optional)

A run can layer an **LLM-as-judge** on top of the deterministic metrics — pick a completion model when starting the run. The judge it uses follows the arm's family:

- **Retrieval arms** → a **faithfulness** judge (phase `eval-score-faithfulness`): reads the retrieved passages and grades 0–1 how well they answer the question.
- **Synthesis arms** → an **answer-quality** judge (phase `eval-score-answer`): reads the prose answer + citations (and the reference answer, if set) and grades 0–1 correctness, completeness, and grounding.

A mixed-family A/B resolves both judges. Both are independent of the deterministic metrics, and both are **fail-open**: a timeout or error never fails the run — the deterministic metrics still stand, the verdict cell shows the error, and the run flags how many judge calls failed. The per-call ceiling is `EVAL_JUDGE_TIMEOUT_MS` (default `120000` ms). Every judge call is recorded as a `usage_event` attributed to the run.

Source: `src/lib/eval/judge.ts`, `src/lib/eval/answer-judge.ts`.

## Cancellation and resilience

A queued or running run can be cancelled from the live banner. Cancellation is cooperative: a queued run is dropped from the queue, and a running run is flagged so the worker stops at the next question boundary (the judge's own timeout bounds the current one).

If the eval worker crashes or is redeployed mid-run, the run is reclaimed by the deployment **refresh sweep** (runs every minute on the crawl worker): any `queued`/`running` run with no live BullMQ job is marked `failed` and audited (`admin.eval_run.orphan-recovered`), so the set is never permanently blocked by the active-run index.

Source: `src/lib/eval/cancel-run.ts`, `src/lib/eval/orphans.ts`.

## Cost

Every LLM call an eval run makes — query embeddings, optional rerank, the synthesis tool's own completions, and the judge — is attributed to the run via `usage_event.eval_run_id`. The run page header and the runs list show the summed cost in the model's native currency. Synthesis arms (`overview`, `deep_research`) are materially more expensive than `search_knowledge`; the cost figure is how you weigh a quality gain against its price. See [Observability](./observability.md) for the underlying cost model.

## Authorization and audit

The whole surface is **admin-only** (the `Evaluation` RBAC subject; editors and viewers get no access). Every mutation is written to the hash-chained audit log under `admin.eval_set.*`, `admin.eval_question.*`, and `admin.eval_run.start` / `.cancel`. The same operations are available over the management MCP server (`create_eval_set`, `upsert_eval_question`, `list_eval_arm_options`, `start_eval_run`, …). See [Integrations, authentication, and roles](./integrations.md) and [Operating Ladan over MCP](./management-mcp.md).

## Worker and configuration

The `eval` worker (queue `eval`) executes runs; it is part of the `worker-all` role and runs standalone as `worker-eval`. See [Production deployment](./deploy.md) for worker roles and [Scaling](./scaling.md) for the queue profile.

| Variable                  | Default  | Purpose                                                                                                       |
| ------------------------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| `EVAL_WORKER_CONCURRENCY` | `1`      | Eval jobs run in parallel per worker. Keep `1` — runs are operator-triggered and LLM/embedding-bound.         |
| `EVAL_JUDGE_TIMEOUT_MS`   | `120000` | Per-call ceiling on the LLM judge. On timeout that question fails open (no score) and the run still finishes. |
