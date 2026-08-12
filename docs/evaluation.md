# Evaluation harness

The **evaluation harness** lets an operator measure _what an integration gets_, not a hypothetical retrieval config. You author golden Q&A sets over a chosen set of collections, then run them through a real **grant**, driving the tool you pick. The harness resolves that arm to the exact config a live request would run (collections ∩ the grant's ceiling, its tag slice, its capabilities, the deployment-default models) and scores the result with the metric family appropriate to the tool. You prove a model, content, rerank, or access change improved quality (or didn't regress it) before shipping.

It lives at `/evaluations` in the operator UI (admin-only). For the retrieval strategies it scores, see [RAG retrieval modes](./rag-retrieval-modes.md). For grants and channels, see [Access model](./access-model.md), [Runtime endpoints](./runtime-endpoint.md), and [Integrations](./integrations.md). For the cost model, see [Observability](./observability.md).

## The three axes

An eval answers: _"For my golden questions, how good is the answer a given grant gets, and does changing X improve it?"_ A run is sliced on three axes:

1. **Arm: what is under test.** Each arm names a **grant** (`{kind: "grant", apiKeyId}`) and resolves to a concrete tool config: collections ∩ the grant's collection ceiling, its tag slice, its capabilities, and the deployment-default models. This is the deployable artifact: "evaluate the assistant's grant" — for a published service, the channel's grant IS the service's serving config. Optional per-arm **overrides** (`mode`, `top_k`) tweak one knob without minting a throwaway grant.
2. **Tool: which strategy to drive.** `search_knowledge` (precise/broad), `deep_retrieve`, `overview`, or `deep_research` invoke the named tool directly with the question as the query. `assistant_chat` instead puts a **host LLM in the loop** — see [Assistant (host-LLM) arms](#assistant-host-llm-arms). The picker only offers tools the arm exposes. You cannot eval a tool a grant's capabilities gate out (it mirrors production). The tool fixes the metric family.
3. **Metric family: selected automatically by the tool's output shape.** Hit-returning tools (`search_knowledge`, `deep_retrieve`) score positionally. Synthesis tools (`overview`, `deep_research`) score their prose answer + citation grounding. Assistant arms score **tool selection** plus the answer family.

The runner reuses the live request-resolution seams (`resolveApiKeyCeiling`, the grant's derived runtime surface via `resolveRuntimeToolArm` — the same row-less build `/mcp/runtime/{channelRef}` serves — and the capability gate) rather than reimplementing them, so an eval cannot drift from what a consumer is served.

Source: `src/lib/eval/resolve-arm.ts`, `src/lib/eval/arm-options.ts`.

## Eval sets and questions

An **eval set** is authored against a **chosen set of collections**, the operator's knowledge under test (e.g. "the Parking-FAQ + Permits collections"), not an abstract model and not every collection on a model. The collections must share one embedding model (a single search cannot cross vector spaces). The model is derived and never picked. Selecting the first collection greys out collections on other models. A set scoped to `{A, B}` is reusable by any grant whose resolved collections cover them.

The primary way to scope a set is **"Test a grant"**: pick the grant (integration) you want to evaluate and its collections pre-fill the (editable) selection, so you don't reconstruct the grant's setup by hand. The set keeps a soft pointer to that grant (`origin_grant_id`) so the run dialog defaults its arm to it, making the flow grant-first end to end (author _from_ a grant, run defaults _to_ that grant). The pointer is a UX hint only: the collections are a snapshot, decoupled from later grant edits, and deleting the grant does not affect the set. Alternatively, create a grant inline (the same api-key dialog) or skip the grant and pick collections manually. It fixes a **match grain** at creation:

| Grain      | Expected ids are…              | When to use                                                                          |
| ---------- | ------------------------------ | ------------------------------------------------------------------------------------ |
| `document` | `source_document.id` / file id | Default. Survives re-indexing and re-embedding. Curate "which page should appear".   |
| `chunk`    | `chunk.id`                     | Scores the exact passage. Precise, but chunk ids change when content is re-embedded. |

A **question** is a query plus the **expected sources** it should retrieve, with an optional **reference answer**. You pick expected sources interactively: type a lookup (pre-filled with the question, but freely editable so you surface a source the test query itself misses), run it across the set's collections, and tick the relevant hits. The UI stores the grain-resolved id and the source URL, and never shows raw UUIDs. The optional reference answer is a gold answer the synthesis judge weights toward. Leave it blank to judge on the answer and its citations alone. A collapsed **Advanced** disclosure for pasting ids remains for scripted ids.

Source: `src/lib/eval/store.ts`, `src/lib/eval/preview.ts`.

## Running an eval (A/B)

A **run** scores a set against **arm A**, and optionally **arm B** for an A/B comparison. Because arms are independent, A/B compares:

- the same grant before and after a service-policy change (a knowledge-tags slice, a collection added, a deployment-default model swap) — run arm A, apply the change, run arm B,
- two different grants over the same questions,
- two tools (e.g. `search_knowledge` broad vs `overview`), or
- one tool under two overrides (precise vs broad, different `top_k`, a `tags`/`formats` caller filter, rerank forced off).

Per-arm overrides live in `params` (`mode`, `topK`, `types`, `tags`, `formats`, `maxHops`, `rerankOverride`). The grant's `knowledge_tags` slice resolves into the arm automatically as the `tags` ceiling (a caller-filter override only narrows within it, exactly as on the live wire), so an eval measures what a real caller would get — and an A/B with `tags` on one arm answers "does slicing this grant to `bygglov` improve precision".

Each run is a BullMQ job on the `eval` queue (one worker, `EVAL_WORKER_CONCURRENCY`, default 1). Status walks `queued → running → completed` (or `failed` / `cancelled`). A `eval_run_one_active_per_set` index allows only one in-flight run per set. The set's **Runs** tab shows a live progress banner and a self-describing card per run (status + the tool(s) tested + the headline metric). The run page shows a per-question results table (one row per question × variant) plus summary cards. For a same-family A/B, it shows the Δ (B − A) per metric.

Each arm is resolved once up front, so a bad arm (tool not exposed, empty collection ceiling, no default completion model registered) fails the run cleanly with a clear message rather than mid-question.

Source: `src/lib/eval/run-eval.ts`, `src/workers/eval.ts`.

## Assistant (host-LLM) arms

The direct tool arms test _retrieval quality_, but a downstream integration (an OpenWebUI model, an Eneo assistant) has a host LLM between the user and the tools — and the most important failure mode there is invisible to retrieval metrics: the model answers from its own memory and never calls a tool. An **assistant arm** (`assistant_chat`) simulates that host: a chosen **completion model** gets the grant's **real generated steering prompt** and the grant's **whole tool surface** and decides for itself which tools to call for each question. Like every arm it is grant-level: the simulation runs over the grant's virtual tool surface (every collection the grant's ceiling reaches, capability-filtered — the same derivation the runtime channel serves), with the synthesis tools (overview, deep retrieve, …) running on the arm's host model. This is how you test the three prompt surfaces that steer a live integration:

- **the steering prompt** — run the grant's generated prompt as arm A and an edited variant as arm B (the launch dialog prefills the variant textarea with the real baseline),
- **the tool descriptions** — routing accuracy shows whether the model picks the right rung of the retrieval ladder for each question,
- **the recipes** — a question can be asked _via a command_: assistant arms then send the recipe's built body (vars substituted) as the user message, so you verify a `/command` actually drives the intended tools.

The launch dialog is purpose-first: the operator picks **"Test the assistant"** (this arm kind) or **"Test search directly"** (the direct tool arms), and only that purpose's fields appear — enabling an A/B copies arm A into arm B so a comparison varies exactly one knob.

An assistant arm configures: the host completion model (per-arm, so A/B across models works; pick the model the integration actually runs), an optional **steering-prompt override**, and — under the dialog's Advanced disclosure — the tool **exposure** (`flat` or `discovery`; under discovery the model must route through `search_tools`/`load_tools` first, and the routing metrics skip those meta-calls) and a step cap (default 12). Questions gain an assistant-only **behavior expectation**: _no particular expectation_ (default), _should look up the answer_ (pick which tools count as the right choice — the picker offers only tools the set's origin grant exposes, with plain-language labels), or _should answer without lookups_ (chit-chat — a knowledge-tool call counts as a miss).

Every result stores the full **conversation transcript** (system prompt, user message, each tool call with its arguments, each tool result, the final answer — long bodies size-capped), opened from the results table, so you can see _why_ a routing metric scored the way it did.

Cost attribution caveat: the host model's own calls are recorded against the run (phase `eval-assistant-chat`), and the judge as always — but LLM/embedding calls _inside_ the tools the host invokes run the live serving path and are attributed as grant-surface serving (like the public chat endpoints), not to the run.

Source: `src/lib/eval/assistant-chat.ts`, `src/lib/eval/resolve-arm.ts`, `src/lib/eval/tool-categories.ts`.

## Metrics

The metric family follows the arm's tool.

### Retrieval tools (`search_knowledge`, `deep_retrieve`)

Positional metrics are **deterministic** (computed in TypeScript against the question's expected ids, no LLM). Each retrieved hit is collapsed to one match id by the set's grain (`document` collapses to `sourceDocumentId ?? sourceId`, `chunk` to `chunkId`).

| Metric   | Meaning                                                                                                                                      |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **P@1**  | Precision@1, the share of questions whose top-ranked hit was an expected source. `1.00` = #1 always relevant.                                |
| **MRR**  | Mean Reciprocal Rank, the average of `1/rank` of the first expected source. `1.00` = always #1, `0.50` = #2 on average.                      |
| **nDCG** | Normalized Discounted Cumulative Gain, overall ranking quality 0 to 1 that rewards placing expected sources higher. `1.00` = ideal ordering. |

Each result row stores the full ranked `SearchHit[]`, so you re-score a corrected golden set without re-running.

### Synthesis tools (`overview`, `deep_research`)

Positional metrics don't apply to prose. Synthesis arms score:

| Metric     | Meaning                                                                                                                                                                               |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Cite P** | Citation precision: of the sources the answer cited, the share that were expected sources, matched by normalized URL. `1.00` = every citation relevant.                               |
| **Cite R** | Citation recall: of the expected sources, the share the answer cited. `1.00` = grounded in all of them.                                                                               |
| **Answer** | Answer-quality judge from 0 to 1: how correct, complete, and grounded the generated answer is (weighted toward the reference answer when set). Present only when a judge is selected. |

Citation grounding is deterministic (URL overlap), so it stands without a judge. The answer score is the optional LLM layer. Each result row stores the prose answer and its citations.

### Assistant arms (`assistant_chat`)

Tool-selection ("toolflow") metrics are deterministic, computed from the ordered tool-call sequence. Routing scores over tool **kinds** (wire names are mapped back through the arm's resolved surface, so a wire-name change never breaks annotations). Only **knowledge** kinds count: helper tools the steering prompt itself mandates (`grounding`, `describe_scope`, `ask_user`) and the discovery meta-tools (`search_tools`, `load_tools`) are neither routing hits nor extraneous.

| Metric                       | Meaning                                                                                                                                                    |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Tool-call rate**           | Of the questions that should use tools, the share where the host made ≥1 knowledge-tool call — the headline "did the steering prompt work" number.         |
| **Routing**                  | Of the routing-scored questions, the share where the **first** knowledge call was an expected tool. The per-row cell also shows "late" (a later call hit). |
| **No-tool compliance**       | Of the "no tool needed" questions, the share where the host correctly made no knowledge call.                                                              |
| **Extraneous**               | Mean knowledge calls outside the question's expected tools (failed calls count — the model chose them).                                                    |
| **Steps**                    | Mean agentic-loop steps used.                                                                                                                              |
| **Cite P / Cite R / Answer** | The answer family, applied to the host's final text and the citations its tool calls returned (deduped by URL).                                            |

A question with no expected tools and no "no tool" mark still contributes to tool-call rate, steps, citations, and the judge — it just doesn't score routing. A crashed or timed-out loop fails open as a zeroed result ("didn't route"), and the run finishes.

Source: `src/lib/eval/metrics.ts`, `src/lib/eval/tool-categories.ts`.

## LLM judge (optional)

A run layers an **LLM-as-judge** on top of the deterministic metrics. Pick a completion model when starting the run. The judge it uses follows the arm's family:

- **Retrieval arms** get a **faithfulness** judge (phase `eval-score-faithfulness`): it reads the retrieved passages and grades from 0 to 1 how well they answer the question.
- **Synthesis arms** get an **answer-quality** judge (phase `eval-score-answer`): it reads the prose answer + citations (and the reference answer, if set) and grades from 0 to 1 correctness, completeness, and grounding.

A mixed-family A/B resolves both judges. Both are independent of the deterministic metrics, and both are **fail-open**: a timeout or error never fails the run. The deterministic metrics still stand, the verdict cell shows the error, and the run flags how many judge calls failed. The per-call ceiling is `EVAL_JUDGE_TIMEOUT_MS` (default `120000` ms). Every judge call is recorded as a `usage_event` attributed to the run.

Source: `src/lib/eval/judge.ts`, `src/lib/eval/answer-judge.ts`.

## Cancellation and resilience

Cancel a queued or running run from the live banner. Cancellation is cooperative: a queued run is dropped from the queue, and a running run is flagged so the worker stops at the next question boundary (the judge's own timeout bounds the current one).

If the eval worker crashes or is redeployed mid-run, the run is reclaimed by the deployment **refresh sweep** (runs every minute on the crawl worker): any `queued`/`running` run with no live BullMQ job is marked `failed` and audited (`admin.eval_run.orphan-recovered`), so the set is never permanently blocked by the active-run index.

Source: `src/lib/eval/cancel-run.ts`, `src/lib/eval/orphans.ts`.

## Cost

Every LLM call an eval run makes (query embeddings, optional rerank, the synthesis tool's own completions, and the judge) is attributed to the run via `usage_event.eval_run_id`. The run page header and the runs list show the summed cost in the model's native currency. Synthesis arms (`overview`, `deep_research`) are materially more expensive than `search_knowledge`. The cost figure is how you weigh a quality gain against its price. See [Observability](./observability.md) for the underlying cost model.

## Authorization and audit

The whole surface is **admin-only** (the `Evaluation` RBAC subject, editors and viewers get no access). Every mutation is written to the hash-chained audit log under `admin.eval_set.*`, `admin.eval_question.*`, and `admin.eval_run.start` / `.cancel`. The same operations are available over the management MCP server (`create_eval_set`, `upsert_eval_question`, `list_eval_arm_options`, `start_eval_run`, …). See [Integrations, authentication, and roles](./integrations.md) and [Operating Ladan over MCP](./management-mcp.md).

## Worker and configuration

The `eval` worker (queue `eval`) executes runs. It is part of the `worker-all` role and runs standalone as `worker-eval`. See [Production deployment](./deploy.md) for worker roles and [Scaling](./scaling.md) for the queue profile.

| Variable                    | Default  | Purpose                                                                                                                          |
| --------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `EVAL_WORKER_CONCURRENCY`   | `1`      | Eval jobs run in parallel per worker. Keep `1`: runs are operator-triggered and LLM/embedding-bound.                             |
| `EVAL_JUDGE_TIMEOUT_MS`     | `120000` | Per-call ceiling on the LLM judge. On timeout that question fails open (no score) and the run still finishes.                    |
| `EVAL_ASSISTANT_TIMEOUT_MS` | `300000` | Per-question ceiling on an assistant arm's whole agentic loop (host model + its tool calls). On timeout the question fails open. |
