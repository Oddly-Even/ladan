import { z } from "zod";

import { SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES_DEFAULT } from "@/lib/mcp/tools/search-knowledge-meta";
import { PII_KINDS } from "@/lib/pii/kinds";

const ConfigSchema = z
  .object({
    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().min(1),
    APP_ENCRYPTION_KEY: z
      .string()
      .min(1, "APP_ENCRYPTION_KEY is required (32 raw bytes, base64-encoded)")
      .refine(
        (v) => {
          try {
            return Buffer.from(v, "base64").length === 32;
          } catch {
            return false;
          }
        },
        { message: "APP_ENCRYPTION_KEY must decode to exactly 32 bytes" },
      )
      .refine(
        (v) => {
          if (process.env.NODE_ENV !== "production") return true;
          // `next build` runs with NODE_ENV=production but only needs env that
          // *parses* — the Docker build stage passes throwaway values and never
          // touches real ciphertexts, so the placeholder is fine there.
          if (process.env.NEXT_PHASE === "phase-production-build") return true;
          // The deterministic CI/dev key (bytes 0..31) is published in this
          // repo's docs; the all-zero key is the other obvious placeholder.
          // Either one in production would expose every encrypted credential.
          const bytes = Buffer.from(v, "base64");
          const isSequential = bytes.every((b, i) => b === i);
          const isZero = bytes.every((b) => b === 0);
          return !isSequential && !isZero;
        },
        {
          message:
            "APP_ENCRYPTION_KEY is the published dev/CI placeholder — generate a real key: openssl rand -base64 32",
        },
      ),
    PUBLIC_BASE_URL: z.url().default("http://localhost:3001"),

    // ---- Cloudflare Turnstile (public-chat bot protection) ----
    // Deployment-wide widget keys. When both are set, operators can require a
    // Turnstile check on individual completion endpoints (`turnstile_enabled`);
    // when unset, the toggle is unavailable. The sitekey is public (handed to
    // browsers); the secret is used server-side against siteverify. Which
    // hostnames may solve the widget is governed by the widget's domain
    // allowlist in the Cloudflare dashboard. Empty string ⇒ unset: secret
    // plumbing (GitHub Actions → Kamal) passes "" for an absent secret.
    TURNSTILE_SITE_KEY: z
      .string()
      .optional()
      .transform((v) => v?.trim() || undefined),
    TURNSTILE_SECRET_KEY: z
      .string()
      .optional()
      .transform((v) => v?.trim() || undefined),

    // ---- Operator bootstrap (one-shot first-login credentials) ----
    // Optional overrides for the `admin`/`admin` seed user that
    // `ensureBootstrapUser` creates on a fresh deployment. The seeded user
    // is flagged `must_change_credentials=true`; first login redirects to
    // /login/change-credentials. Useful if the operator wants a less-
    // guessable starting point but still doesn't want to write code.
    LADAN_BOOTSTRAP_USERNAME: z.string().min(1).optional(),
    LADAN_BOOTSTRAP_PASSWORD: z.string().min(1).optional(),

    // ---- OAuth 2.1 resource server (MCP authorization) ----
    // Identity provider that issues JWTs Ladan will accept on oauth-mode MCP
    // servers. When unset, oauth-mode servers cannot be used — the boot
    // validator (src/lib/auth/oauth/boot.ts) refuses startup if any oauth
    // rows exist while this is missing. Static-bearer servers remain
    // unaffected when this is unset.
    OAUTH_ISSUER: z.url().optional(),
    // Override for the JWKS URL. Common case in containerized dev: the IdP
    // has two hostnames — a canonical one in the JWT's `iss` claim (e.g.
    // `http://keycloak.orb.local:8090`) and a backchannel hostname reachable
    // from inside the server's container network (e.g. port 8080 on the
    // same host). Without an override, discovery would walk from
    // `${OAUTH_ISSUER}/.well-known/openid-configuration` against the
    // canonical URL, which the server can't reach. Set this to the
    // backchannel JWKS URL while leaving `OAUTH_ISSUER` on the canonical
    // one — `iss` validation still matches byte-for-byte, but key fetching
    // hits the reachable network. Also covers air-gapped deployments and
    // non-OIDC OAuth servers that don't expose discovery at all. See
    // docs/oauth.md for the full pattern.
    OAUTH_JWKS_URI: z.url().optional(),
    // Optional global audience override. When unset, the expected `aud` for
    // an oauth-mode server is derived per-resource:
    //   `${PUBLIC_BASE_URL}/mcp/${slug}`
    // matching RFC 8707 / MCP spec.
    OAUTH_AUDIENCE: z.string().min(1).optional(),
    // Space-delimited (RFC 6749) default scopes that every oauth-mode server
    // inherits unless its `required_scopes` column overrides. Empty string =
    // no default. Per-server `required_scopes` semantics:
    //   NULL → inherit this default
    //   [] → explicit "no scope check" override
    //   [...] → replace the default (not additive)
    OAUTH_DEFAULT_SCOPES: z
      .string()
      .default("")
      .transform((s) =>
        s
          .split(/\s+/)
          .map((t) => t.trim())
          .filter((t) => t.length > 0),
      ),
    // Seconds of clock skew tolerated when verifying JWT `exp` / `nbf`
    // claims. Containerized deployments (especially Docker on macOS) are
    // prone to small drifts between the IdP and the app container.
    OAUTH_CLOCK_TOLERANCE_SECONDS: z.coerce.number().int().min(0).max(120).default(30),
    // Dot-path of the JWT claim carrying the end-user's role names, used for
    // per-user policy + role→resource bindings on oauth-mode servers. IdPs
    // differ: Keycloak nests under `realm_access.roles`, others emit a flat
    // `roles`. String values are comma/space split; arrays are taken as-is.
    // Empty (default) disables role extraction from the token.
    OAUTH_ROLES_CLAIM: z.string().default(""),
    // Dot-path of the JWT claim carrying the end-user's group names (commonly
    // `groups`). Empty (default) disables group extraction.
    OAUTH_GROUPS_CLAIM: z.string().default(""),

    // ---- Embedded authorization server (MCP enterprise-managed auth) ----
    // Ladan runs a minimal OAuth AS for the ID-JAG profile (SEP-990 /
    // draft-ietf-oauth-identity-assertion-authz-grant): the enterprise IdP
    // issues an Identity Assertion JWT Authorization Grant, and Ladan's token
    // endpoint (/api/oauth/token) exchanges it for a Ladan-signed access token
    // audience-restricted to one `enterprise_oauth`-mode MCP server. See
    // docs/oauth.md and src/lib/auth/as/.
    //
    // Issuer identifier of the embedded AS. Must be the canonical public
    // origin — the enterprise IdP addresses ID-JAGs to it (`aud`) and fetches
    // `${AS_ISSUER}/.well-known/oauth-authorization-server` at registration.
    // Default: PUBLIC_BASE_URL (trailing slash trimmed).
    AS_ISSUER: z.url().optional(),
    // Lifetime of access tokens minted by the token endpoint. Short by design:
    // there are no refresh tokens — the requesting app exchanges a fresh
    // ID-JAG instead — and the stateless MCP request path re-verifies every
    // call, so nothing depends on long-lived tokens.
    AS_ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(300),
    // Issuer of the ID-JAG assertions Ladan accepts (the enterprise IdP, e.g.
    // `https://<org>.okta.com`). Defaults to OAUTH_ISSUER, so a single-IdP
    // deployment configures one issuer once. The boot validator refuses
    // startup when enterprise_oauth-mode servers exist but neither is set.
    IDJAG_TRUSTED_ISSUER: z.url().optional(),
    // Backchannel JWKS override for the ID-JAG issuer — same escape hatch as
    // OAUTH_JWKS_URI (canonical `iss` hostname unreachable from the server's
    // network, air-gapped deployments, non-OIDC issuers).
    IDJAG_JWKS_URI: z.url().optional(),
    // Space-delimited allowlist of requesting-app client ids accepted at the
    // token endpoint. Empty (default) = any: the IdP is the policy point (it
    // decides which apps get ID-JAGs); this is defense in depth. The POSTed
    // `client_id` must always byte-match the assertion's `client_id` claim
    // regardless of this setting.
    IDJAG_ALLOWED_CLIENT_IDS: z
      .string()
      .default("")
      .transform((s) =>
        s
          .split(/\s+/)
          .map((t) => t.trim())
          .filter((t) => t.length > 0),
      ),

    // ---- Operator-login OIDC client (optional) ----
    // When set, the /login page shows a "Sign in with IdP" button alongside
    // the local username/password form. The callback at
    // /api/auth/oidc/callback exchanges the auth code for tokens, verifies
    // the id_token, requires the `ladan:admin` scope, and upserts a
    // `source='idp'` user. Operators without an IdP just leave these unset
    // and rely on local user accounts.
    OAUTH_CLIENT_ID: z.string().min(1).optional(),
    OAUTH_CLIENT_SECRET: z.string().min(1).optional(),
    // Scopes requested in the authorize URL — must include `openid` for an
    // id_token, and `ladan:admin` so the resulting token grants the
    // operator privilege. Override if the IdP names the admin scope
    // differently or requires extras.
    OAUTH_OPERATOR_SCOPES: z.string().default("openid email profile ladan:admin"),

    // TTL for the in-process bearer-auth cache on the MCP hot path (skips the
    // argon2id verify + grant-row reads on repeat calls with the same key).
    // Bounds how long a revoked/rotated key could keep working if an
    // invalidation path were ever missed (the service functions invalidate
    // explicitly, so normally revocation is immediate). `0` disables caching.
    // See src/lib/auth/api-key-auth-cache.ts.
    AUTH_CACHE_TTL_MS: z.coerce.number().int().min(0).default(60_000),

    // ---- S3-compatible object storage for uploaded files ----
    // Endpoint of the S3-compatible service. Examples:
    //   AWS:        https://s3.us-east-1.amazonaws.com
    //   R2:         https://<account>.r2.cloudflarestorage.com
    //   MinIO dev:  http://minio:9000
    S3_ENDPOINT: z.url(),
    S3_REGION: z.string().default("us-east-1"),
    S3_BUCKET: z.string().min(1),
    S3_ACCESS_KEY_ID: z.string().min(1),
    S3_SECRET_ACCESS_KEY: z.string().min(1),
    /** MinIO + path-style hosters need this true. AWS works either way. */
    S3_FORCE_PATH_STYLE: z.coerce.boolean().default(true),
    /** Per-upload byte cap. Default 50 MB; operators with bigger files bump via env. */
    MAX_UPLOAD_BYTES: z.coerce
      .number()
      .int()
      .min(1)
      .default(50 * 1024 * 1024),

    /**
     * TTL for rows in the generic staging tier (`POST /api/uploads`). Bytes
     * land in `staged_file` and are consumed by `ingest_urls` (one-shot
     * delete). Anything not consumed within the TTL is purged by the
     * `cleanupExpiredStagedFiles` job. Default 24h.
     */
    STAGED_FILE_TTL_HOURS: z.coerce.number().int().min(1).default(24),

    // Retention window for the `query_signal` analytics table. The gap-mine job
    // prunes rows older than this after each run, capping the table at a fixed
    // steady-state size (also a privacy control — redacted query text does not
    // accumulate forever). The miner only needs recent rows.
    QUERY_SIGNAL_RETENTION_DAYS: z.coerce.number().int().min(1).default(90),

    // How many retrieved sources each `query_signal` row stores (the per-query
    // input→output record, see docs/personal-data.md). Bounds the jsonb column;
    // knowledge tools return ~a dozen hits, research graphs keep more
    // internally, so the default covers what shaped the answer.
    QUERY_SIGNAL_RETRIEVED_CAP: z.coerce.number().int().min(1).max(100).default(20),

    // Show the in-app grant session viewer (top-level /sessions browser + the
    // grant detail tab) that walks a grant's sessions and their retrieval chain.
    // Gates the UI only — `query_signal` keeps recording regardless, since it
    // also backs Insikter gap-mining and the personal-data explainability duty.
    // Turn off to keep that activity out of the operator console (operators with
    // Langfuse configured can still reach the full traces there).
    SESSION_VIEWER_ENABLED: z.coerce.boolean().default(true),

    // Which detected personal-data kinds the ingest pipelines MASK in indexed
    // text (docs/personal-data.md). Masked matches are replaced with a
    // placeholder before chunking/embedding, so the value never reaches chunks,
    // vectors, or search results; the scan still counts them. Emails are
    // deliberately not masked by default — contact addresses are real content
    // on municipal pages. Empty string disables masking; applies to NEW
    // ingests (re-crawl/re-push to rewrite existing content).
    PII_MASK_KINDS: z
      .string()
      .default("personnummer,samordningsnummer")
      .transform((s) => [
        ...new Set(
          s
            .split(",")
            .map((t) => t.trim().toLowerCase())
            .filter((t) => t.length > 0),
        ),
      ])
      .pipe(z.array(z.enum(PII_KINDS))),

    // Grace window for the daily `embedding_cache` orphan purge (reconcile
    // worker). Cache rows are written before their chunk commits, so rows
    // younger than this are kept even when they look unreferenced. The purge
    // itself is always on — it is what makes content deletion reach Tier-1
    // vectors (a privacy control, see docs/personal-data.md).
    EMBEDDING_CACHE_PURGE_MIN_AGE_HOURS: z.coerce.number().int().min(1).default(48),

    // ---- Worker concurrency (vertical scaling knobs) ----
    // Number of jobs each worker process handles in parallel. Horizontal
    // scaling — running multiple replicas of the same worker — is the
    // first lever; these knobs are the second. Multiple replicas with low
    // concurrency give finer-grained backpressure; fewer replicas with
    // higher concurrency amortize per-process boot cost.
    //
    // Defaults match the historical hardcoded values: crawl is mostly I/O,
    // file-ingest is CPU+network-heavy (PDF extraction + embedding round-trips).
    CRAWL_WORKER_CONCURRENCY: z.coerce.number().int().min(1).default(2),
    FILE_INGEST_WORKER_CONCURRENCY: z.coerce.number().int().min(1).default(1),
    // Hard ceiling on one transcription provider call. A provider that accepts
    // the request and then never answers would otherwise hold the file-ingest
    // worker slot forever (the in-flight call keeps renewing the BullMQ lock,
    // so stall detection never fires).
    TRANSCRIBE_TIMEOUT_MS: z.coerce.number().int().min(1000).default(600_000),
    // Push ingestion (async). The push drain job rides the file-ingest worker —
    // there is deliberately no dedicated worker-concurrency knob. These bound the
    // drain's work and the REST endpoints' batching/backpressure.
    // Chunks embedded per provider call inside one drain run (cross-document
    // saturation — fill the array ceiling instead of one tiny call per doc).
    PUSH_EMBED_BATCH_SIZE: z.coerce.number().int().min(1).max(2048).default(64),
    // Pending docs claimed per drain run; a full claim re-enqueues to keep
    // draining in bounded jobs rather than one unbounded transaction.
    PUSH_MAX_DOCS_PER_RUN: z.coerce.number().int().min(1).default(200),
    // Max items accepted in one bulk push request (413 over cap).
    PUSH_MAX_BATCH: z.coerce.number().int().min(1).default(500),
    // Backpressure ceiling: bulk push returns 429 when the count of `pending`
    // source documents exceeds this (real outstanding work, not queue depth).
    PUSH_MAX_QUEUE_DEPTH: z.coerce.number().int().min(1).default(10_000),
    // Reconcile rebuilds per-(collection,type) HNSW-indexed derived tables.
    // Distinct tuples never contend for correctness (separate tables), but each
    // does a bulk vector load + a CPU-heavy HNSW build, so the default is 1 to
    // keep a small box responsive — bump it on a machine with cores to spare.
    RECONCILE_WORKER_CONCURRENCY: z.coerce.number().int().min(1).default(1),
    // Embedding-model migration backfill — re-embeds a collection's chunk texts
    // under the target model. Embedding-API-bound; default low so a bulk retire
    // doesn't saturate the provider rate limit across many collections at once.
    MIGRATE_WORKER_CONCURRENCY: z.coerce.number().int().min(1).default(1),
    // Eval runs are LLM/embedding-bound (retrieval + optional rerank + optional
    // judge per question × variant). Default 1 so concurrent runs don't saturate
    // the provider; the per-run jobId already prevents a run executing twice.
    EVAL_WORKER_CONCURRENCY: z.coerce.number().int().min(1).default(1),
    // Exec worker runs untrusted tabular SQL in a throwaway DuckDB instance off
    // the web request process (see EXEC_INLINE). This is the back-pressure knob:
    // it caps how many memory-capped DuckDB instances run at once regardless of
    // inbound tool-call volume. Keep low — each instance can use up to
    // FILE_WORKBENCH_QUERY_MEMORY_MB.
    EXEC_WORKER_CONCURRENCY: z.coerce.number().int().min(1).default(2),

    // Cadence of the `storage-sweep` repeatable job (on the crawl worker) that
    // measures the instance's platform-storage footprint — Postgres size plus an
    // authoritative S3 `ListObjectsV2` walk — into `storage_metric_snapshot`. The
    // S3 walk is O(objects), so this runs far less often than the 1-min refresh
    // sweep; default 6h. Min 1 min guards against a typo turning it into a busy
    // loop that hammers S3 list pricing.
    STORAGE_SWEEP_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(60_000)
      .default(6 * 60 * 60_000),

    // Path to a host directory bind-mounted read-only into the app/worker, on the
    // filesystem backing Postgres + MinIO data. When set, the /usage disk-headroom
    // panel `statfs`-es it for REAL total/used/free, live — no deploy-time
    // measurement, no staleness. Unset (e.g. local dev) → no disk projection. The
    // deploy mounts the host volume and sets this.
    STORAGE_DISK_STATFS_PATH: z.string().optional(),

    // Which queues the combined `worker-all` role consumes. Comma-separated subset
    // of crawl,file-ingest,reconcile,migrate,eval (default: all). Lets one slim
    // deployment split the combined worker across a few containers for independent
    // horizontal scaling without the full per-queue stack. Standalone worker-*
    // roles ignore this. Schedulers live inside their queue's worker, so keep
    // `crawl` running somewhere (refresh sweep) and `file-ingest` somewhere
    // (mcp/staged cleanup). An unknown name fails fast at boot.
    WORKER_QUEUES: z
      .string()
      .default("crawl,file-ingest,reconcile,migrate,eval,exec")
      .transform((s) => [
        ...new Set(
          s
            .split(",")
            .map((t) => t.trim().toLowerCase())
            .filter((t) => t.length > 0),
        ),
      ])
      .pipe(
        z
          .array(z.enum(["crawl", "file-ingest", "reconcile", "migrate", "eval", "exec"]))
          .nonempty(),
      ),
    // Per-call ceiling on the eval LLM judge. Generous by default — a self-hosted
    // model doing structured (JSON-schema) output can be slow on the first call
    // (e.g. vLLM compiling the grammar). On timeout the judge fails open: that
    // question gets no judge score and the run still finishes. Lower it for a fast
    // hosted model; raise it for a slow self-hosted one.
    EVAL_JUDGE_TIMEOUT_MS: z.coerce.number().int().min(1000).default(120_000),
    // Per-question ceiling on an assistant-arm eval's whole agentic loop (host
    // model + its tool calls, up to maxSteps). On timeout the question fails
    // open (zeroed toolflow result) and the run continues.
    EVAL_ASSISTANT_TIMEOUT_MS: z.coerce.number().int().min(1000).default(300_000),

    // ---- Code mode (`mode: "code"`) ----
    // Limits for the in-process QuickJS sandbox that runs model-written
    // orchestration JS (the `run_code` tool). See src/lib/mcp/code-mode.ts and
    // src/lib/codemode/quickjs-executor.ts.
    CODEMODE_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(2000),
    CODEMODE_MAX_TOOL_MS: z.coerce.number().int().min(100).max(60_000).default(10_000),
    CODEMODE_MEMORY_LIMIT_MB: z.coerce.number().int().min(8).max(512).default(64),
    CODEMODE_MAX_TOOL_CALLS: z.coerce.number().int().min(1).max(1000).default(50),
    CODEMODE_MAX_OUTPUT_BYTES: z.coerce.number().int().min(1024).default(100_000),
    CODEMODE_MAX_LOG_BYTES: z.coerce.number().int().min(256).default(20_000),

    // ---- Saved-function / routine sandbox profiles ----
    // Two additional QuickJS limits profiles on top of CODEMODE_* (the
    // interactive profile). PURE_FN_* bounds a standalone pure saved-function
    // run (host hook points: mapping, transforms) — tiny, because a pure run
    // has no host calls and executes synchronously on the calling thread.
    // ROUTINE_* bounds one routine execution. The executor charges time parked
    // on host calls (LLM, tools) against the wall clock, so ROUTINE_TIMEOUT_MS
    // must cover the SUM of all host-call latency in a run, not guest CPU.
    // Resolvers live in src/lib/sandbox/limits.ts; see
    // docs/rfcs/saved-functions-and-routines.md.
    PURE_FN_TIMEOUT_MS: z.coerce.number().int().min(10).max(10_000).default(100),
    PURE_FN_MEMORY_LIMIT_MB: z.coerce.number().int().min(8).max(256).default(16),
    ROUTINE_TIMEOUT_MS: z.coerce.number().int().min(1000).max(1_800_000).default(300_000),
    ROUTINE_MAX_TOOL_MS: z.coerce.number().int().min(100).max(600_000).default(120_000),
    ROUTINE_MEMORY_LIMIT_MB: z.coerce.number().int().min(8).max(1024).default(128),
    ROUTINE_MAX_TOOL_CALLS: z.coerce.number().int().min(1).max(5000).default(200),
    ROUTINE_MAX_OUTPUT_BYTES: z.coerce.number().int().min(1024).default(1_000_000),
    ROUTINE_MAX_LOG_BYTES: z.coerce.number().int().min(256).default(100_000),
    // LLM budget for one routine run, enforced by the llm/agent bridge
    // (src/lib/codemode/llm-bridge.ts), counted across llm.generate calls and
    // agent.run steps.
    ROUTINE_MAX_LLM_CALLS: z.coerce.number().int().min(1).max(500).default(20),
    ROUTINE_MAX_LLM_TOKENS: z.coerce.number().int().min(1000).default(200_000),

    // ---- File-workbench tabular query sandbox ----
    // Limits for the per-call throwaway DuckDB instance that runs model-written
    // SQL (the `query_table` tool, also reachable as `codemode.queryTable` inside
    // run_code). These feed the lockdown SET barrage + the result/timeout caps in
    // src/lib/files/tabular/duckdb.ts. Defaults match the historical hardcoded
    // values, so changing nothing changes nothing. The shared resolver lives in
    // src/lib/sandbox/limits.ts.
    FILE_WORKBENCH_QUERY_MEMORY_MB: z.coerce.number().int().min(16).max(4096).default(256),
    FILE_WORKBENCH_QUERY_TEMP_MB: z.coerce.number().int().min(16).max(8192).default(256),
    FILE_WORKBENCH_QUERY_THREADS: z.coerce.number().int().min(1).max(16).default(1),
    FILE_WORKBENCH_QUERY_TIMEOUT_MS: z.coerce.number().int().min(100).max(120_000).default(10_000),
    FILE_WORKBENCH_QUERY_ROW_LIMIT: z.coerce.number().int().min(1).max(100_000).default(500),
    // Soft cap on the on-disk read-through cache of materialized tabular files
    // (deterministic temp path per content-addressed storage key, so repeat
    // queries skip the S3 fetch). When the cache exceeds this, the oldest entries
    // are evicted. Process-local — each web/worker process keeps its own.
    FILE_WORKBENCH_CACHE_MAX_MB: z.coerce.number().int().min(0).default(1024),

    // Run tabular `query_table` SQL inline in the calling process, or dispatch it
    // to the `exec` worker for process isolation (a native DuckDB crash/OOM then
    // can't take the web tier down). Default inline (true): isolation is opt-in so
    // no topology breaks by default — a deployment that hasn't started the exec
    // worker would otherwise hang query_table. To enable isolation: set
    // EXEC_INLINE=false AND run the `worker-exec` role (or `worker-all`, whose
    // default WORKER_QUEUES already includes `exec`). Explicit enum, not
    // `coerce.boolean`, so "false" parses as false.
    EXEC_INLINE: z
      .enum(["true", "false"])
      .default("true")
      .transform((s) => s === "true"),
    // Enqueue-side ceiling for waiting on an exec job to finish. The dispatcher
    // raises this to always exceed the in-sandbox query timeout, so DuckDB's own
    // interrupt fires first (clean QueryRejectedError) rather than a queue timeout.
    EXEC_JOB_TIMEOUT_MS: z.coerce.number().int().min(1000).max(180_000).default(30_000),

    // ---- Crawl rate limiting ----
    // Max HTTP requests per minute the crawler makes against a single source.
    // First crawl (no existing pages) uses the initial rate; subsequent
    // refreshes use the refresh rate. Lower = more polite, less risk of IP ban.
    CRAWL_RATE_INITIAL: z.coerce.number().int().min(1).default(60),
    CRAWL_RATE_REFRESH: z.coerce.number().int().min(1).default(30),
    // Concurrent HTTP pages inside one crawl job. Separate from
    // CRAWL_WORKER_CONCURRENCY, which controls how many BullMQ crawl jobs this
    // worker process accepts at once.
    CRAWL_PAGE_CONCURRENCY: z.coerce.number().int().min(1).default(1),
    // Crawlee's internal autoscaled-pool memory budget per crawl runner. This
    // is not a Docker/container limit; set container memory separately.
    CRAWLEE_MEMORY_MBYTES: z.coerce.number().int().min(128).default(1024),
    // Wall-clock cap for one Crawlee request handler. Ladan indexes pages
    // inside the handler, so this must cover chunking, embedding, DB writes,
    // and linked-file discovery for large municipal HTML appendices.
    CRAWL_REQUEST_HANDLER_TIMEOUT_SECS: z.coerce
      .number()
      .int()
      .min(30)
      .default(15 * 60),
    // Max HTML response body size accepted for extraction/indexing. A value
    // of 0 disables the guard. Huge HTML exports can otherwise force the
    // worker through expensive DOM/text conversion and trigger container OOMs.
    CRAWL_MAX_HTML_BYTES: z.coerce
      .number()
      .int()
      .min(0)
      .default(8 * 1024 * 1024),
    // Large-page visibility + provider backpressure. Oversized municipal
    // appendices are preserved, but embedding provider calls stay batched.
    CRAWL_LARGE_PAGE_TEXT_WARN_CHARS: z.coerce.number().int().min(10_000).default(300_000),
    // Chunks embedded per provider call during a crawl. Matches the push path's
    // PUSH_EMBED_BATCH_SIZE default — embedding APIs take 100+ inputs per
    // request, so small batches just multiply round-trips. Lower it only for a
    // provider that rejects large input arrays.
    CRAWL_EMBED_BATCH_SIZE: z.coerce.number().int().min(1).max(2048).default(64),

    // ---- Health classification ----
    // Fallback ceiling (minutes) for the "stuck" detector when no p95 run
    // history exists yet. Once enough runs complete, the dynamic p95×2
    // ceiling takes over. Default 120 min covers ~7k-page sitemaps at 60 rpm.
    HEALTH_STUCK_FALLBACK_MINUTES: z.coerce.number().int().min(5).default(120),

    // ---- OpenTelemetry (Phase 2 observability) ----
    // Master switch. Off in tests; flip to "true" in docker-compose / prod
    // and point OTEL_EXPORTER_OTLP_ENDPOINT at a collector or backend.
    // The SDK is only registered when this is "true"; otherwise every
    // trace.getActiveSpan() call site hits the noop tracer and is free.
    OTEL_ENABLED: z.coerce.boolean().default(false),
    OTEL_EXPORTER_OTLP_ENDPOINT: z.url().default("http://localhost:4318"),
    // Comma-separated `key=value` pairs for backends needing auth headers
    // (e.g. Honeycomb's `x-honeycomb-team`, Grafana Cloud Basic auth).
    OTEL_EXPORTER_OTLP_HEADERS: z.string().optional(),
    OTEL_SERVICE_NAME: z.string().default("ladan"),
    OTEL_DEPLOYMENT_ENVIRONMENT: z.string().default("production"),
    // Set to "true" to surface the OTel SDK's internal diagnostic logs at DEBUG.
    OTEL_DEBUG: z.coerce.boolean().default(false),

    // ---- Built-in telemetry store ----
    // Bearer for the in-app OTLP/HTTP ingest routes (/api/otlp/v1/*). Setting it
    // enables the routes; unset (default) they answer 404. To make Ladan its own
    // telemetry backend, point the exporter at the app and pass the same key:
    //   OTEL_EXPORTER_OTLP_ENDPOINT=http://<web-host>:3000/api/otlp
    //   OTEL_EXPORTER_OTLP_HEADERS=authorization=Bearer <key>
    // A static deployment-config bearer (not a DB-backed api_key grant): both
    // ends of the connection are env on the same deployment, and a grant would
    // only add a manual minting step to every rollout. Generate with e.g.
    // `openssl rand -base64 32`.
    OTEL_INGEST_KEY: z.string().min(16).optional(),
    // Days of spans/logs the built-in store keeps. The recurring
    // `cleanup-otel-expired` job on the file-ingest worker prunes by event time.
    OTEL_RETENTION_DAYS: z.coerce.number().int().min(1).default(30),

    // ---- Langfuse (plane-2 observability) ----
    // Server-side export keys. When all three are set AND OTEL_ENABLED=true, the
    // OTel SDK routes traces to Langfuse (client-side masked) instead of the
    // generic OTLP endpoint; absent, traces fall back to OTEL_EXPORTER_OTLP_ENDPOINT.
    // Read raw from process.env in src/lib/otel/bootstrap.ts (instrumentation runs
    // before this schema is parsed), so these entries exist for validation +
    // discoverability only — bootstrap does not import config. The bootstrap also
    // accepts a LANGFUSE_BASE_URL alias; the canonical name is LANGFUSE_BASEURL.
    LANGFUSE_PUBLIC_KEY: z.string().min(1).optional(),
    LANGFUSE_SECRET_KEY: z.string().min(1).optional(),
    LANGFUSE_BASEURL: z.url().optional(),
    // Browser-facing Langfuse base URL (e.g. http://localhost:3100) and project
    // id, used only to build "open full trace" links in the audit viewer.
    // Both optional: when unset, audit rows simply don't render a trace link.
    LANGFUSE_HOST: z.url().optional(),
    LANGFUSE_PROJECT_ID: z.string().min(1).optional(),

    // ---- Audit ----
    // When "true", `/24`-mask (IPv4) / `/48`-mask (IPv6) the caller IP recorded
    // on audit_log rows. Off by default — operators who need exact IPs for
    // incident response keep the full address.
    AUDIT_MASK_IP: z.coerce.boolean().default(false),

    // ---- Client IP resolution ----
    // How many trailing X-Forwarded-For hops were appended by proxies WE control
    // (Traefik/nginx/ingress in front of the app). The client IP is taken that
    // many entries from the RIGHT of the list, so a caller cannot spoof it by
    // sending their own X-Forwarded-For — anything they send sits further left.
    // Default 1 = the documented single-reverse-proxy topology. Set 2 behind a
    // CDN + proxy chain. Set 0 when the app is exposed directly with no proxy:
    // forwarded headers are then ignored entirely and the IP is unknown (the
    // Next.js request surface carries no TCP peer address). This IP feeds the
    // grant `ipAllowCidrs` policy gate, per-IP rate limits, and audit rows.
    TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(1),

    // ---- MCP retrieval output ----
    // Wire-format byte ceiling for a `search_knowledge` / `deep_retrieve` tool
    // response. The formatter fits the answer under this cap — trimming snippets,
    // then dropping the lowest-score hits — before returning. Lower it to satisfy
    // an MCP host that enforces a stricter tool-output limit than Ladan's 32 KB
    // default (some hosts reject tool output above ~10 KB). Set it too low and
    // results collapse toward the "No matches." sentinel, so keep headroom for at
    // least one expanded hit. Counts UTF-8 bytes — multibyte text (Swedish å/ä/ö,
    // the "→" glyph) is larger in bytes than in characters.
    SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES: z.coerce
      .number()
      .int()
      .min(1024)
      .default(SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES_DEFAULT),

    // Deployment default locale for MCP tool *titles* (the human-readable display
    // label a host/LLM sees — not the wire `name`). Resolved per request from
    // `defaultToolTitle()` in src/lib/mcp/i18n/tool-titles.ts. Scoped to the MCP
    // surface only: this does NOT change the operator-UI language (that's next-intl,
    // cookie/path-based) or tool descriptions (English). Mirrors the operator-UI
    // default in src/i18n/routing.ts (`sv`). Set to "en" for an English deployment.
    MCP_DEFAULT_LOCALE: z.enum(["sv", "en"]).default("sv"),
  })
  .refine((c) => !!c.TURNSTILE_SITE_KEY === !!c.TURNSTILE_SECRET_KEY, {
    message: "TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY must be set together",
  });

export type Config = z.infer<typeof ConfigSchema>;

let cached: Config | null = null;

export function loadConfig(): Config {
  if (cached) return cached;
  cached = ConfigSchema.parse(process.env);
  return cached;
}

/** Test seam — drop the memoized config so a follow-up `loadConfig()` re-reads env. */
export function _resetConfigCache(): void {
  cached = null;
}
