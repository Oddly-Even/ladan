# Deploy Ladan in production

Ladan ships as a single Docker image (`ghcr.io/oddly-even/ladan`) that runs in several roles depending on its `CMD`:

| Role               | Command            | What it does                                                                                                                                                                                                                                                                                                                       |
| ------------------ | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app`              | `app` (default)    | Next.js server: UI, REST API, MCP transports                                                                                                                                                                                                                                                                                       |
| `worker-crawl`     | `worker-crawl`     | BullMQ worker for the `crawl` queue                                                                                                                                                                                                                                                                                                |
| `worker-files`     | `worker-files`     | BullMQ worker for the `file-ingest` queue. Also drains [push](./push-ingestion.md) sources (chunk + embed pushed documents), runs the recurring push-pending sweep, and runs one `pii-remask` pass at boot (see [Personal data](./personal-data.md)). No separate push worker.                                                     |
| `worker-reconcile` | `worker-reconcile` | BullMQ worker for the `reconcile` queue. Also runs the daily `embedding-cache-purge` job that deletes Tier-1 cache rows no chunk references anymore (grace window `EMBEDDING_CACHE_PURGE_MIN_AGE_HOURS`).                                                                                                                          |
| `worker-migrate`   | `worker-migrate`   | BullMQ worker for embedding-model migrations                                                                                                                                                                                                                                                                                       |
| `worker-eval`      | `worker-eval`      | BullMQ worker for the `eval` queue (evaluation runs). Also runs the daily `gap-mine` job that clusters low-quality `query_signal` rows into knowledge-gap themes and prunes the table past `QUERY_SIGNAL_RETENTION_DAYS`, plus the on-demand `brief-enrich` job that generates the [morning brief](./morning-brief.md)'s headline. |
| `worker-exec`      | `worker-exec`      | BullMQ worker for the `exec` queue. Runs untrusted tabular `query_table` SQL off the web tier (process isolation). Only needed when `EXEC_INLINE=false`. See [Sandboxing](./sandboxing.md#process-isolation--the-exec-worker).                                                                                                     |
| `worker-all`       | `worker-all`       | All six queue workers in one process (small-footprint)                                                                                                                                                                                                                                                                             |
| `migrate`          | `migrate`          | Apply pending drizzle migrations and exit                                                                                                                                                                                                                                                                                          |
| CLI                | `cli <args>`       | Operator CLI inside the running image                                                                                                                                                                                                                                                                                              |

All roles use the same image. Orchestrators (compose, k8s, Fly, Railway) pick the command.

You'll need three backing services. Ladan does not embed them:

- **Postgres 16+** with the `pgvector` and `pgcrypto` extensions installable (the `migrate` role creates them on first run).
- **Redis 7+**, used only by BullMQ (queues + schedulers).
- **S3-compatible object storage**: AWS S3, Cloudflare R2, Backblaze B2, MinIO. The bucket must exist before first upload. The app does not auto-create it.

OpenTelemetry is optional and off by default.

---

## 1. Quick start: single VPS via Docker Compose

The fastest path from `git clone` to a running install. Best for homelabs, demos, and small single-tenant installs.

```sh
git clone https://github.com/Oddly-Even/ladan.git
cd ladan
cp .env.example .env

# Generate the encryption key (required, not rotatable):
echo "APP_ENCRYPTION_KEY=$(openssl rand -base64 32)" >> .env
# Generate the MinIO/S3 secret (the stack refuses to boot without it):
echo "S3_SECRET_ACCESS_KEY=$(openssl rand -hex 24)" >> .env

# Boot the stack: app + workers + postgres + redis + minio
docker compose --env-file .env -f deploy/compose.yml up -d
```

That's it. Browse to <http://localhost:3001>, log in as `admin` / `admin`, and you'll be redirected to `/login/change-credentials` to rotate the bootstrap account.

The MinIO admin console runs at <http://localhost:9001>, bound to loopback only — use an SSH tunnel to reach it remotely (credentials come from `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` in `.env`). The bucket named in `S3_BUCKET` is created automatically by the `minio-bootstrap` one-shot.

### Putting it behind a reverse proxy

The quick start exposes the app directly on `:3001` over plain HTTP, fine for a trial on a private network. For anything internet-facing, front it with a TLS-terminating reverse proxy and tighten three things:

1. **Enable the proxy.** The `app` service in `deploy/compose.yml` carries a commented Traefik label block as a template — set `LADAN_HOST` in `.env` and uncomment it (or use your own proxy).
2. **Remove the `ports: "3001:3001"` mapping** from the `app` service. If callers can still reach the app directly, they bypass the proxy — and can forge the forwarded client IP.
3. **Set `TRUSTED_PROXY_HOPS=1` in `.env`** (see [Configuration](./configuration.md)). This makes the proxy-appended `X-Forwarded-For` hop the trusted client IP for grant IP allowlists, per-IP rate limits, and audit rows. Leave it at the compose default `0` only while the app is directly exposed.

Send HSTS from the proxy (Traefik: a `headers` middleware with `stsSeconds`; Caddy and nginx have equivalents) — the app does not set it itself, since it never knows whether TLS terminated upstream. The app sets the other baseline security headers on every response (`X-Frame-Options`, `nosniff`, `Referrer-Policy`, a report-only CSP — see `next.config.mjs`), and operator login is brute-force throttled per client IP + username.

**Tail logs:**

```sh
docker compose -f deploy/compose.yml logs -f app worker-crawl worker-files worker-reconcile
```

**Stop / restart:**

```sh
docker compose -f deploy/compose.yml down            # stop, keep volumes
docker compose -f deploy/compose.yml down -v         # stop AND delete data (destructive)
```

---

## 2. Bring your own services

The `deploy/compose.yml` bundles Postgres + Redis + MinIO for convenience. In a real deployment you usually point at managed services instead.

Edit `.env`:

```sh
DATABASE_URL=postgres://USER:PASS@HOST:5432/DB
REDIS_URL=rediss://default:PASS@HOST:6379

# Cloudflare R2 example:
S3_ENDPOINT=https://<account>.r2.cloudflarestorage.com
S3_REGION=auto
S3_BUCKET=ladan-prod
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
S3_FORCE_PATH_STYLE=true

# AWS S3 example:
# S3_ENDPOINT=https://s3.us-east-1.amazonaws.com
# S3_REGION=us-east-1
# S3_FORCE_PATH_STYLE=false

# Backblaze B2 example:
# S3_ENDPOINT=https://s3.us-west-002.backblazeb2.com
# S3_REGION=us-west-002
```

Then either:

- Delete the `postgres`, `redis`, `minio`, and `minio-bootstrap` services from `deploy/compose.yml` and remove the `depends_on` entries for them, or
- Skip Compose entirely and use [k8s](#3-kubernetes) / [PaaS](#4-flyio--railway--render).

The Postgres must support the `pgvector` extension. Managed options that ship it: AWS RDS (since 15.2), Supabase, Neon, Crunchy Bridge, Aiven. The `migrate` role runs `CREATE EXTENSION IF NOT EXISTS vector` on boot, which requires that the role connecting via `DATABASE_URL` has `CREATE` privilege on the database (or that the extension is pre-created by a superuser).

### Small-footprint / constrained-network deploy

`deploy/compose.yml` runs the four queue workers as four separate containers, giving you independent horizontal scaling. Some hosts can't spare that many containers, e.g. a Podman host whose `subnet_pools` can't allocate enough addresses for an 8-service stack.

`deploy/compose.slim.yml` collapses the four worker services into a single `worker-all` container that consumes all four queues in one process:

```sh
docker compose --env-file .env -f deploy/compose.slim.yml up -d
```

| Stack                     | Services                                                                                                                     | Count |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ----- |
| `deploy/compose.yml`      | migrate · app · worker-crawl · worker-files · worker-reconcile · worker-migrate · postgres · redis · minio · minio-bootstrap | 10    |
| `deploy/compose.slim.yml` | migrate · app · **worker-all** · postgres · redis · minio · minio-bootstrap                                                  | 7     |
| slim + BYO pg/redis/s3    | migrate · app · **worker-all** (pg + redis + object store external)                                                          | 3     |

**Trade-off.** `worker-all` gives up _independent_ horizontal scaling. `--scale worker-all=N` scales every queue together, not one at a time. _Vertical_ scaling is unchanged: each queue still honors its own `CRAWL_WORKER_CONCURRENCY` / `FILE_INGEST_WORKER_CONCURRENCY` / `RECONCILE_WORKER_CONCURRENCY` / `MIGRATE_WORKER_CONCURRENCY` inside the single process. When you need per-queue worker containers back, switch to `deploy/compose.yml`.

> Two unrelated things are both called "migrate". The one-shot **`migrate`** role applies pending _drizzle schema_ migrations and exits. The **`worker-migrate`** queue (folded into `worker-all`) runs _embedding-model_ migrations at runtime.

---

## 3. Kubernetes

Same image, four long-running roles: one Deployment per role plus one Job for `migrate`.

Minimum manifest sketch (adjust to your conventions):

```yaml
# migration Job. Runs once per release, blocks the rollout via initContainers/argo sync waves
apiVersion: batch/v1
kind: Job
metadata:
  name: ladan-migrate
spec:
  backoffLimit: 2
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: migrate
          image: ghcr.io/oddly-even/ladan:v0.1.0
          args: ["migrate"]
          envFrom:
            - secretRef:
                name: ladan-env
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: ladan-app
spec:
  replicas: 2 # scale horizontally; sessions are stateless
  selector:
    matchLabels: { app: ladan, role: app }
  template:
    metadata:
      labels: { app: ladan, role: app }
    spec:
      containers:
        - name: app
          image: ghcr.io/oddly-even/ladan:v0.1.0
          args: ["app"]
          ports:
            - containerPort: 3001
          envFrom:
            - secretRef:
                name: ladan-env
          livenessProbe:
            httpGet: { path: /api/healthz, port: 3001 }
            periodSeconds: 15
          readinessProbe:
            httpGet: { path: /api/readyz, port: 3001 }
            periodSeconds: 5
          resources:
            requests: { cpu: 200m, memory: 512Mi }
            limits: { cpu: 1, memory: 1Gi }
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: ladan-worker-crawl
spec:
  replicas: 2 # scale horizontally, workers compete safely for jobs
  selector:
    matchLabels: { app: ladan, role: worker-crawl }
  template:
    metadata:
      labels: { app: ladan, role: worker-crawl }
    spec:
      containers:
        - name: worker-crawl
          image: ghcr.io/oddly-even/ladan:v0.1.0
          args: ["worker-crawl"]
          envFrom:
            - secretRef:
                name: ladan-env
          # No HTTP, so no readiness/liveness probes. Rely on `kubectl logs`
          # and BullMQ's own stalled-job recovery.
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: ladan-worker-files
spec:
  replicas: 1 # file-ingest default; bump alongside cloud parsers
  # … as above, args: ["worker-files"]
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: ladan-worker-reconcile
spec:
  replicas: 1 # derived index reconciliation; scale if index lag grows
  # … as above, args: ["worker-reconcile"]
```

Wrap a `Service` + `Ingress` around `ladan-app` only. The workers never receive inbound traffic.

The `ladan-env` Secret holds the same key/value pairs as the `.env.example`. Keep `APP_ENCRYPTION_KEY` in a separate Secret or external secret store (Vault, External Secrets Operator, AWS Secrets Manager) since rotation invalidates everything.

---

## 4. Fly.io / Railway / Render

These platforms model "one image, N processes" natively.

### Fly.io

`fly.toml` (one app, multiple process groups):

```toml
app = "ladan"
primary_region = "arn"

[build]
  image = "ghcr.io/oddly-even/ladan:v0.1.0"

[processes]
  app          = "app"
  worker_crawl = "worker-crawl"
  worker_files = "worker-files"
  worker_reconcile = "worker-reconcile"

[http_service]
  internal_port = 3001
  force_https = true
  processes = ["app"]

[[http_service.checks]]
  path = "/api/healthz"
  method = "GET"

[deploy]
  release_command = "migrate"      # runs the migrate role once before the rollout
```

Set secrets via `fly secrets set DATABASE_URL=... APP_ENCRYPTION_KEY=...`. Use Fly Postgres / Upstash Redis / R2 for managed backing services, or run them in separate Fly apps.

Scale workers with `fly scale count worker_crawl=3` / `fly scale count worker_files=2` / `fly scale count worker_reconcile=2`.

### Railway / Render

Both expect a Dockerfile (we have one) and a start command per service. Define four services pointing at the same Dockerfile:

| Service            | Start command      |
| ------------------ | ------------------ |
| `app`              | `app`              |
| `worker-crawl`     | `worker-crawl`     |
| `worker-files`     | `worker-files`     |
| `worker-reconcile` | `worker-reconcile` |

Wire a "pre-deploy" or "release" hook to run the `migrate` command before each rollout. Add managed Postgres + Redis add-ons, configure S3 via env vars.

---

## 5. Scaling

> **Sizing the fleet.** This section covers the scaling _mechanics_ (how to add
> replicas / raise concurrency). For workload-based sizing (how many workers you
> need for X sites / pages / files, full-vs-slim, and fitting an instance cap),
> see [Scaling and capacity planning](scaling.md).

### Horizontal: more worker processes

Workers are stateless. Multiple instances connecting to the same Redis queue compete safely. Each job is locked to one worker until acked or its lock times out. **Run as many replicas as you want.** Job ordering is best-effort, never strict.

**Compose:**

```sh
docker compose -f deploy/compose.yml up -d --scale worker-crawl=3 --scale worker-files=2 --scale worker-reconcile=2
```

**Kubernetes:** bump `spec.replicas` on the worker Deployments. Add an HPA keyed on CPU or BullMQ queue depth (via a custom metric or KEDA's BullMQ scaler) if traffic is bursty.

**Fly / Railway:** scale per process group via `fly scale count …` or the platform UI.

Schedulers (`registerRefreshSweep`, `registerStorageSweep`, `scheduleMcpCleanup`, `scheduleStagedCleanup`) are idempotent. N replicas don't cause N× scheduler fan-out. Only one replica wins each scheduler upsert in Redis. The rest no-op.

The **`storage-sweep`** job runs on the crawl worker every `STORAGE_SWEEP_INTERVAL_MS` (default 6h). It measures the instance's platform-storage footprint (Postgres size plus an authoritative S3 `ListObjectsV2` walk) into the `storage_metric_snapshot` table, surfaced on the admin-only **`/usage`** page and the `GET /api/admin/storage` endpoint. See [Storage metering](./storage-metering.md).

### Vertical: concurrency per worker

Each worker runs multiple jobs in parallel inside one process. The defaults are tuned for the bundled extractors and embedding round-trips:

- `CRAWL_WORKER_CONCURRENCY`: default `2`. Prefer horizontal replicas with low per-process concurrency for production crawls. Use `1` when embedding providers are slow or memory is tight.
- `FILE_INGEST_WORKER_CONCURRENCY`: default `1`. PDF extraction + embedding round-trips are CPU- and network-heavy. Keep low unless you swap in a network-bound cloud parser.
- `RECONCILE_WORKER_CONCURRENCY`: default `2`. Derived index reconciliation is database-heavy. Scale gradually if the **Systemstatus** queue cards show persistent lag.
- `CRAWLEE_MEMORY_MBYTES`: default `1024`. Crawlee's internal autoscaled-pool budget per crawl runner. This is not a container limit, so set Docker/Dokploy memory limits separately.
- `CRAWL_LARGE_PAGE_TEXT_WARN_CHARS`: default `300000`. Logs a warning when an HTML page is large enough to deserve attention. Content is still preserved.
- `CRAWL_EMBED_BATCH_SIZE`: default `64`. Number of chunks per embedding provider request during crawl indexing.

Setting both lower than the number of replicas gives finer-grained backpressure (more replicas, less per-replica concurrency). Setting them higher amortizes the per-process boot cost (fewer replicas, more parallelism per replica).

### Horizontal: more app replicas

The `app` role is stateless (sessions ride a signed encrypted cookie). Run N replicas behind a load balancer, no sticky sessions required. The flip side of statelessness: an individual session cookie cannot be revoked server-side — logout clears the browser's copy, and the cookie expires after 7 days. The revocation lever for a compromised operator account is **disabling the user** (Administration → Users): RBAC re-reads the user row on every gated call, so a disabled user's existing cookies stop working immediately. The MCP transport keeps its session state in-memory keyed by `Mcp-Session-Id`. The streaming HTTP transport reconstitutes from disk-persisted session rows on cross-replica requests, so you don't need to pin clients to one replica.

### Database connections

Each `app` / worker process opens a small Postgres pool (`postgres` library default, ~10). If you scale to dozens of replicas, front Postgres with PgBouncer or use a managed pooler (e.g. Supabase, RDS Proxy, Neon's pooler).

### Operator health surfaces

Two operator pages read this fleet, split by audience:

- **Källhälsa** (`/health`, readable with `read Health`) answers "are the sources fresh and working?". It folds every source kind (web, file, open-data, push, curated) across all collections into a severity-led overview: a count of what needs attention, a "Behöver åtgärd" action list, and a searchable "Alla källor" table with each source's status, last success, and next run. It carries no queue or worker telemetry.
- **Systemstatus** (`/systemstatus`, also `read Health`) is the platform-team view of this deployment's runtime: live BullMQ queue cards (active / waiting / utilization, refreshing every 5s), a newest-first failed-job list with queue-level re-run (`manage Health`), and the historical throughput / duration / queue-depth / embedding-cost charts. Worker capacity is shown via each queue's configured concurrency. A per-process worker-heartbeat table (pid / uptime) is not built yet.

Source: `src/lib/health/source-overview.ts` (Källhälsa data), `src/lib/queue/health.ts` (`loadQueueHealth` + `loadFailedJobs`), and the pages under `src/app/[locale]/(app)/health` and `src/app/[locale]/(app)/systemstatus`.

---

## 6. Upgrading

1. Pin a new image tag in `deploy/compose.yml` (or your k8s manifests / `fly.toml`):

   ```sh
   # in .env
   IMAGE_TAG=v0.2.0
   ```

2. Pull and run the one-shot migrate role first:

   ```sh
   docker compose --env-file .env -f deploy/compose.yml pull
   docker compose --env-file .env -f deploy/compose.yml run --rm migrate
   ```

3. Restart `app` + workers:

   ```sh
   docker compose --env-file .env -f deploy/compose.yml up -d
   ```

For zero-downtime upgrades on k8s, the `migrate` Job runs as a pre-rollout hook. The app Deployment rolls only after migrations succeed. Worker Deployments tolerate restarts. In-flight jobs are returned to the queue when their lock expires (~30s) and picked up by the new worker pod.

---

## 7. Backups & disaster recovery

Three data stores hold state. Back them up on different cadences:

| Store                | Backup target                     | Cadence           | Notes                                                                                                                                                                    |
| -------------------- | --------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Postgres             | `pg_dump` or managed snapshots    | Daily, hourly WAL | Includes all metadata, embeddings, MCP servers, sources, audit log. Source of truth.                                                                                     |
| S3 bucket            | S3 versioning or lifecycle copy   | Continuous        | Uploaded files. Lose this and `Collections` + `MCP file-workbench` files become unreachable.                                                                             |
| Redis                | Not critical                      | None required     | BullMQ in-flight jobs. AOF in `deploy/compose.yml` lets a Redis restart resume without data loss. Total loss costs you at most the queue contents at the moment of loss. |
| `APP_ENCRYPTION_KEY` | Out-of-band (1Password, Vault, …) | Once, then never  | NOT in the database. Lose it and every encrypted provider credential + MCP bearer is gone.                                                                               |

Restore order: encryption key, then Postgres, then S3, then Redis (start empty).

---

## 8. Operator CLI inside the image

The image includes the same operator CLI you use in dev. Run any subcommand against a deployed install:

```sh
# Compose:
docker compose -f deploy/compose.yml run --rm app cli --help

# Standalone:
docker run --rm --env-file .env ghcr.io/oddly-even/ladan:latest cli list users
```

Common uses: provisioning the first set of embedding models, minting API keys for service-to-service callers, listing crawl runs.

---

## 9. Reference

- **Env schema:** `src/lib/config.ts` is the authoritative list. `.env.example` mirrors it.
- **Migrations:** `drizzle/migrations/*.sql`. Applied by `src/lib/db/migrate.ts`.
- **Health endpoints:** `GET /api/healthz` (liveness), `GET /api/readyz` (DB + Redis reachability).
- **OAuth/MCP setup:** see `docs/oauth.md`.
- **Observability:** see `docs/observability.md`.
