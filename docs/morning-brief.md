# Morning brief (Sedan sist)

The brief is the compact "Sedan sist" section of the service-led Översikt (`/`). The page leads with the service ledger (see [Knowledge services](./services.md)); the brief answers "what happened since my last visit?" below it as generated, text-first prose instead of KPI cards. Facts come from the database on every render. An LLM writes only the mode-4 headline and transition sentences, cached to about one call per day, with a templated fallback so the page never blocks on generation. On a service-less empty instance the mode-1 brief collapses entirely: the service builder empty state is the onboarding.

## Anatomy

Fixed in every mode, top to bottom:

1. **Dateline**. Mono uppercase. Covers the gap since the operator's previous visit ("sedan du var här i fredags"), never an arbitrary 24 h window. Two columns on `user` (`brief_last_visit_at`, `brief_prev_visit_at`) anchor it. The previous-visit column only advances on the first visit of a new reporting day (`REPORTING_TIME_ZONE`), so the dateline stays stable across same-day refreshes.
2. **Headline**. One sentence that passes judgement, never a bare number. Key objects render in the brand color and link to their pages.
3. **Body**. At most two paragraphs, each stating a condition plus its consequence. Nouns link to their objects. States render as inline chips (green ok, yellow warning, brand in-progress).
4. **Action row**. At most three buttons, exactly one primary. When candidates compete, priority order wins: broken things (failed jobs and stuck retries, provider faults, cost caps), then weak or unanswered questions, then aging content, then receipts. "Delayed" means STUCK retry-backoff jobs only (`attemptsMade > 0`, no scheduler key). Scheduler ticks always park in the BullMQ delayed set, so raw counts would cry wolf on every healthy instance. "Kör om fördröjda jobb" opens a confirm dialog that lists the exact failed and stuck jobs (same labels as `/systemstatus`) before anything runs, with a link to the per-job controls on `/systemstatus`.
5. **Phase section** under a hairline (see modes below).
6. **Status footer**. Quiet dot badges plus "Hela läget →" to `/systemstatus`. The **services** dot is derived from the service lifecycle counts (attention, ongoing builds, all live), never from queues. The **system** dot reports processing health (failed or stuck jobs, provider faults), so it can never claim "alla tjänster aktiva". Masking and month cost follow. Deviations move UP into the body. The footer stays calm.

The caps (two paragraphs, three actions, one primary) are enforced in code by `clampModel`, not requested in a prompt. Overruns throw outside production.

## The four modes

Mode selection is deterministic data rules (`resolveBriefMode`), never the LLM:

| Mode               | Rule                                                | Section                                                                                                                        |
| ------------------ | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 1 Tom instans      | No sources and no knowledge spaces                  | One primary action into the service builder. No zeros, no KPIs. Superseded by the Översikt empty state when no services exist. |
| 2 Under uppbyggnad | Chain incomplete, or indexing in flight             | The same four steps as a live status list, with "Skapa åtkomst →" on the missing link.                                         |
| 3 Utan spårning    | Chain complete but the query-tracking opt-in is off | A dimmed, dashed, labeled ghost preview of the question list. Never mistakable for real data.                                  |
| 4 Full drift       | Otherwise                                           | The most-asked questions over 7 days, weak hits in warning tone.                                                               |

Mode 2 polls a read-only server action every 5 s and refreshes the page when the numbers move or the chain heals. Creating the åtkomst while indexing still runs flips the headline to a receipt ("Klart — ställ en testfråga …").

A calm day in mode 4 (nothing failed, delayed, capped, weak, or open, and no service in attention) collapses the brief to three sentences with zero action buttons. The question list and footer remain. Shorter is the feature. Drafts and active builds never fake calm prose: with ongoing services the calm copy states that builds are in progress instead of claiming everything is in sync.

## Query tracking is opt-in

`query_signal` logging (the data behind [Insights](./insights.md) and the brief's question facts) is off by default. Mode 3 exists to say so. "Slå på spårning" flips `instance_settings.query_tracking_enabled` through the audited `setQueryTrackingCommand`, also reachable from `/settings` and the management MCP op `set_query_tracking`. The read path is fail-closed with a 30 s in-process cache (`src/lib/analytics/query-tracking.ts`). See [Personal data](./personal-data.md) for what a row contains.

## Generation and caching

The deterministic brief (facts, mode, template sentences) recomputes on every render. Only mode 4's headline and paragraph lead-ins come from the LLM:

- The page hashes the sentence-bearing fact subset (job counts, weak-query ids, gap ids, query totals, service lifecycle counts) into a **facts signature**. Volatile telemetry (indexing progress, cost, timestamps) is excluded so a quiet instance keeps one signature all day.
- Cache table `morning_brief`, one row per (reporting day, locale). A `ready` row with a matching signature renders. Anything else renders the template NOW and enqueues a `brief-enrich` job on the `eval` queue. The job id folds in the signature, so repeat visits coalesce.
- The worker generates with the helper-default completion model (`runHelperObject`, call phase `brief-headline`, feature `operator-assist`) and then **hydrates** the output against the facts snapshot carried on the job: refs the prompt never handed out are dropped, and any digit-bearing claim the facts don't contain rejects the whole output. Links come from object ids, never from model text.
- Every failure path (no helper model, timeout, disabled feature, cost cap, failed hydration) writes a `failed` row and the template stands. The page cannot break on generation.

Cost lands under the `operator-assist` feature bucket in [cost tracking](./cost-tracking.md).

## RBAC degradation

A facet the operator's ability cannot read is omitted, never claimed healthy. Without `read Usage` the cost dot and cap sentences disappear. Without `manage Health` the retry button becomes a link to `/systemstatus`. Non-admins in mode 3 lose the tracking button but keep the persondata answer.

Source: `src/lib/brief/`, `src/app/[locale]/(app)/page.tsx`, `src/app/[locale]/(app)/_components/brief/`, `src/app/actions/brief.ts`, `src/lib/queue/eval-queue.ts`, `src/workers/start/eval.ts`, `src/lib/analytics/query-tracking.ts`.
