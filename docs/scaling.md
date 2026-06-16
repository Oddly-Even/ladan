# Scaling and capacity planning

How to size the worker fleet for a given workload, and how to fit Ladan into a
platform that caps the number of instances per stack. Read this _before_ you
deploy. It turns "we have ~500 sites" into concrete replica counts and env
values.

This guide owns the sizing model. [`deploy.md` §5](deploy.md#5-scaling) covers
the scaling _mechanics_ (how to add replicas on compose / k8s / Fly).

Source: `src/lib/config.ts` (concurrency + crawl-rate defaults),
`src/lib/queue/refresh-sweep.ts` + `src/lib/db/schema.ts` (`refreshIntervalMinutes`),
`src/workers/all.ts` (the `worker-all` process), `deploy/compose.yml`,
`deploy/compose.slim.yml`.

---

## 1. What drives load

Each BullMQ queue has a distinct resource profile. The default per-process
concurrency is tuned for the bundled extractors:

| Queue         | Job = …                      | Profile                                      | Default concurrency env            | Binding constraint                                |
| ------------- | ---------------------------- | -------------------------------------------- | ---------------------------------- | ------------------------------------------------- |
| `crawl`       | one source (site)            | I/O + in-handler embedding, **rate-limited** | `CRAWL_WORKER_CONCURRENCY=2`       | `CRAWL_RATE_REFRESH=30` rpm/source, embedding API |
| `file-ingest` | one file                     | CPU + network (PDF extract + embed)          | `FILE_INGEST_WORKER_CONCURRENCY=1` | per-file extraction + embedding time              |
| `reconcile`   | one (collection, type) tuple | DB (HNSW rebuild), **coalesced**             | `RECONCILE_WORKER_CONCURRENCY=2`   | rarely a bottleneck, ≤4 tuples per collection     |
| `migrate`     | one collection               | embedding-API, **episodic**                  | `MIGRATE_WORKER_CONCURRENCY=1`     | only runs during an embedding-model retire        |
| `eval`        | one eval run                 | LLM/embedding, **manual**                    | `EVAL_WORKER_CONCURRENCY=1`        | operator-triggered only                           |
| `exec`        | one code/SQL run             | CPU (isolated), **on-demand**                | `EXEC_WORKER_CONCURRENCY=2`        | only runs when `EXEC_INLINE=false`                |

Two takeaways before the math:

- **Crawl and file-ingest are the only queues you size against workload.**
  Reconcile, migrate, eval, and exec are cheap, episodic, manual, or opt-in.
- **Concurrency is per process.** A worker container runs that many jobs in
  parallel. Total parallelism = `replicas × concurrency`. Both levers are env
  vars / replica counts. No code change, no new env vars.

---

## 2. Sizing the crawl fleet

A crawl job fetches one source's pages sequentially (`CRAWL_PAGE_CONCURRENCY=1`)
at a polite rate: `CRAWL_RATE_INITIAL=60` rpm on the first crawl,
`CRAWL_RATE_REFRESH=30` rpm on refreshes. One container runs
`CRAWL_WORKER_CONCURRENCY` (call it **C**, default 2) sources at once. So a
single source of `P` pages takes roughly `P / rate` minutes.

There are **two regimes**, and they size very differently:

### Initial backfill (crawl everything once, want it done fast)

Uses the 60 rpm initial rate. Wall-clock to drain the whole catalog:

```
backfill_minutes ≈ (sites × pages_per_site) / (60 × C × replicas)
```

This is the regime where replicas earn their keep. You're racing to first-index
the corpus.

### Steady-state refresh (keep it fresh, day to day)

Each source re-crawls every `refreshIntervalMinutes` (default **1440** = daily,
per-source, jittered) at the 30 rpm refresh rate. You only need enough capacity
to fit one refresh of every source inside its window:

```
replicas ≈ ⌈ (sites × pages_per_site) / (30 × C × 1440) ⌉
```

The daily window is so large that **one crawl container (C=2) covers most
installs**. Don't over-provision for steady state. Size replicas for the
backfill you tolerate, then let them idle.

### Worked examples

| Sites | Pages/site | Total pages | Steady-state            | Backfill time (config)               |
| ----- | ---------- | ----------- | ----------------------- | ------------------------------------ |
| 50    | 200        | 10 000      | 1× C=2                  | ~1.4 h (1 replica, C=2)              |
| 200   | 300        | 60 000      | 1× C=2                  | ~8.3 h (1 replica, C=2)              |
| 500   | 300        | 150 000     | 1× C=2 (or bump to C=4) | ~10 h (1 replica, C=4) or 2 replicas |
| 2000  | 150        | 300 000     | 4× C=2                  | ~10 h (4 replicas, C=2)              |

> **Embedding caveat.** Every crawled page is chunked and embedded _inside_ the
> request handler. If the embedding provider is slow, per-page time exceeds the
> 2 s rate floor and crawl becomes **API-bound**. More crawl replicas won't
> help. The levers are then `CRAWL_EMBED_BATCH_SIZE` (default 64) and the
> provider's own throughput/rate limit, not replica count.

---

## 3. Sizing file-ingest

A file-ingest job extracts one file (PDF or doc) into text, then chunks, then
embeddings. Assume a typical office PDF takes `t_f ≈ 30 s–2 min` including
embedding (large or scanned files run longer). File-ingest is bursty (operators
bulk-upload), so size against **drain time** for a batch of `N` files:

```
drain_minutes ≈ N × t_f / (replicas × FILE_INGEST_WORKER_CONCURRENCY)
```

| Files in batch | Config             | Drain time (t_f = 60 s) |
| -------------- | ------------------ | ----------------------- |
| 100            | 1 replica, conc 1  | ~1.7 h                  |
| 1000           | 1 replica, conc 1  | ~16.7 h                 |
| 1000           | 4 replicas, conc 1 | ~4.2 h                  |

Raise `FILE_INGEST_WORKER_CONCURRENCY` only when extraction is network-bound
(e.g. you swap in a cloud parser). The default 1 reflects CPU-bound local PDF
extraction that doesn't benefit from in-process parallelism.

---

## 4. Reconcile, migrate, eval, exec: rules of thumb

These don't scale with crawl/file workload:

- **reconcile**: keep the default `2`. Jobs are coalesced (multiple enqueues
  collapse to one per `(collection, type)` tuple) and a collection has at most
  four tuples. Scale up only if the **Index health** tab shows persistent lag.
- **migrate**: keep `1`. It only runs during an embedding-model retire and is
  deliberately serialized so a bulk retire doesn't saturate the provider.
- **eval**: keep `1`. Manual, operator-triggered runs.
- **exec**: keep the default `2`. It only consumes work when `EXEC_INLINE=false`
  (out-of-process code/SQL execution); inline execution needs no worker at all.

In the slim stack these all ride inside `worker-all` (which consumes every queue
in `WORKER_QUEUES`). In the full per-queue stack, reconcile and migrate get their
own containers; add `worker-eval` / `worker-exec` containers (or a `worker-all`)
if you run evaluations or out-of-process exec. Either way they are not part of
the crawl/file sizing budget.

---

## 5. Full vs. slim: which compose file

| Use…                        | When                                                                                                                 |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `deploy/compose.yml` (full) | You want one container per queue and lots of replicas, the classic per-queue horizontal split.                       |
| `deploy/compose.slim.yml`   | Your platform **caps instances per stack**, or you BYO Postgres/Redis and want the smallest footprint. Still scales. |

- **Full** = 10 services (`migrate`, `app`, 4× worker, `postgres`, `redis`,
  `minio`, `minio-bootstrap`). One container per queue, so per-queue horizontal
  scaling.
- **Slim** = 7 services (`migrate`, `app`, `worker-all`, `postgres`, `redis`,
  `minio`, `minio-bootstrap`), or **3** if you point `DATABASE_URL` / `REDIS_URL`
  / `S3_ENDPOINT` at managed services and drop the backing services. `worker-all`
  runs all queues in one process
  (`src/workers/all.ts`), and keeps per-queue _vertical_ scaling via the
  concurrency env vars.

### Independent horizontal scaling inside the slim stack

`worker-all` consumes the queues named in **`WORKER_QUEUES`** (default: all
six — `crawl`, `file-ingest`, `reconcile`, `migrate`, `eval`, `exec`; `exec`
only runs work when `EXEC_INLINE=false`). To scale queues independently
_without_ the full per-queue stack, run
**more than one** `worker-all` container with different `WORKER_QUEUES` and
`--scale` each on its own, e.g. a heavy `crawl,file-ingest` worker scaled to 3
and a light `reconcile,migrate,eval` worker at 1. This gives the full stack's
per-queue horizontal axis at a fraction of the container count.

> **Keep the schedulers running.** Repeatable schedulers register _inside_ their
> queue's worker: the `crawl` queue registers the refresh sweep and `file-ingest`
> registers mcp/staged cleanup. Whatever split you choose, make sure `crawl` and
> `file-ingest` each run in _some_ process, otherwise scheduled refreshes /
> cleanups never fire. The schedulers are idempotent, so running them in more
> than one process is harmless.

`deploy/compose.slim.yml` ships this split as a commented example next to
`worker-all`.

---

## 6. Scaling under an instance cap (vertical)

If your platform limits the number of instances (services/containers/pods) per
stack, you can't add a worker container per queue. Two rules:

1. **Spend slots on what must be separate, collapse the rest.** The `migrate`
   service is one-shot. It runs migrations and exits, freeing its slot. `app`
   needs ≥1. Everything else collapses into a single `worker-all` (slim).
2. **Scale work by raising concurrency, not replicas.** Inside one `worker-all`
   process, bump `CRAWL_WORKER_CONCURRENCY`, `FILE_INGEST_WORKER_CONCURRENCY`,
   `RECONCILE_WORKER_CONCURRENCY`, `MIGRATE_WORKER_CONCURRENCY`,
   `EVAL_WORKER_CONCURRENCY` in `.env`. Each one **is** that queue's worker count
   inside the process, so "I want 2 crawl workers, 1 ingest, 3 reconcile" is just:

   ```
   CRAWL_WORKER_CONCURRENCY=2
   FILE_INGEST_WORKER_CONCURRENCY=1
   RECONCILE_WORKER_CONCURRENCY=3
   MIGRATE_WORKER_CONCURRENCY=1
   EVAL_WORKER_CONCURRENCY=1
   ```

   Restart `worker-all` to apply. The process runs the sum of those jobs in
   parallel. Give the container enough CPU/memory to match (see §7).

3. **Or split queues across a couple of slots.** When one extra slot is
   available, set `WORKER_QUEUES` per container to put the heavy queues
   (`crawl,file-ingest`) on their own scalable worker and the rest on another.
   Independent horizontal scaling without the full stack (see §5).

**Worked example: a 6-slot cap, BYO nothing:**

```
slot 1  migrate     (one-shot, exits, slot reusable)
slot 1  app
slot 2  worker-all   ← raise CRAWL/FILE/RECONCILE concurrency here
slot 3  postgres
slot 4  redis
        └─ slots 5–6 free: split with WORKER_QUEUES, e.g. a worker-all on
           "crawl,file-ingest" you can --scale, plus one on the rest, or
           give the single worker-all more CPU/memory.
```

To shrink to **3 slots**, move Postgres + Redis to managed services
(`DATABASE_URL` / `REDIS_URL`) and run only `app` + `worker-all` (+ the one-shot
`migrate`).

The compose files ship these combinations as **commented "sizing profiles"**
next to `worker-all`. Uncomment the env block that matches your tier.

---

## 7. Resource budget (CPU / memory per role)

Both compose files ship these as **commented `deploy.resources.limits`**. Start
here and tune against `/health` (see §8). `docker compose up` honors `limits`.
Swarm/k8s also use `reservations` for scheduling.

| Role                          | Small (≤200 sites) | Medium (≤1k sites) | Large (≤5k sites) |
| ----------------------------- | ------------------ | ------------------ | ----------------- |
| `app`                         | 0.5 cpu / 512 M    | 1 cpu / 1 G        | 2 cpu / 2 G       |
| `worker-crawl`                | 1 cpu / 1.5 G      | 1.5 cpu / 2 G      | 2 cpu / 3 G       |
| `worker-files`                | 1 cpu / 1.5 G      | 1.5 cpu / 2 G      | 2 cpu / 3 G       |
| `worker-reconcile`            | 0.5 cpu / 512 M    | 1 cpu / 1 G        | 1 cpu / 1 G       |
| `worker-migrate`              | 0.5 cpu / 512 M    | 0.5 cpu / 512 M    | 1 cpu / 1 G       |
| `worker-all` (slim, combined) | 2 cpu / 3 G        | 3 cpu / 4 G        | 4 cpu / 6 G       |
| `postgres`                    | 1 cpu / 1 G        | 2 cpu / 4 G        | 4 cpu / 8 G       |
| `redis`                       | 0.5 cpu / 512 M    | 0.5 cpu / 512 M    | 1 cpu / 1 G       |

> `CRAWLEE_MEMORY_MBYTES` (default 1024) is Crawlee's _internal autoscaled-pool
> budget per crawl runner_, **not** a container limit. Set both: the container
> limit caps the process, `CRAWLEE_MEMORY_MBYTES` caps Crawlee's in-process
> pool. Crawl/file container memory scales with their concurrency, so raise the
> limit when you raise `CRAWL_WORKER_CONCURRENCY` / `FILE_INGEST_WORKER_CONCURRENCY`.

---

## 8. Postgres connections

Each `app` / worker process opens a small Postgres pool (~10 connections,
postgres.js default). Across dozens of replicas this adds up. Front Postgres
with **PgBouncer** or a managed pooler (Supabase, RDS Proxy, Neon's pooler) once
you pass a few dozen processes.

---

## 9. Validating against live signals

Sizing math gets you a starting point. The running system tells you the truth:

- **`/health`**: per-queue throughput, success rate, and utilization, plus the
  **Index health** tab (reconcile lag).
- **`GET /api/health/queue-status`**: raw counts per queue: `active`,
  `waiting`, `delayed`, `failed`, `maxConcurrency`, utilization.

Rule: if a queue's utilization pins at ~100% with a **growing `waiting`** count,
it's under-provisioned. Add a replica (full stack) or raise that queue's
concurrency env var (slim). If `waiting` stays near zero, you have headroom to
scale down.
