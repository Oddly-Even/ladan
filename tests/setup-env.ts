/**
 * Loaded by Vitest BEFORE every test file's imports (`setupFiles` in
 * vitest.config.ts). Sets the env vars our modules read at import time so
 * `src/lib/config.ts`, `src/lib/db/client.ts`, etc. can resolve cleanly.
 *
 * `DATABASE_URL` / `REDIS_URL` are pointed at this fork's per-worker slice
 * (`ladan_test_<VITEST_POOL_ID>` + matching Redis index), which
 * `global-setup.ts` provisions. The pure `unit` project never connects, so the
 * values it computes here are inert.
 */
import { currentWorkerId, workerDatabaseUrl, workerRedisUrl } from "./helpers/worker-db";

const workerId = currentWorkerId();

// Force-override DATABASE_URL so tests can never accidentally hit the dev DB,
// even when compose-env sets it to the dev value. Each integration fork gets
// its own `ladan_test_<id>` database so files can run in parallel.
process.env.DATABASE_URL = workerDatabaseUrl(workerId);

// Same trick for Redis: route this fork to its own logical DB (Redis supports
// 16 indices per instance). The dev worker uses index 0 — without this, a
// running `bun run worker:dev` cancels test-created schedulers via the
// self-healing path (it can't find the test-only crawl_source in its own DB).
process.env.REDIS_URL = workerRedisUrl(workerId);

// 32 bytes of 0x01 — fine for tests, never use in prod.
process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 1).toString("base64");
// Force-override (not `??=`): the devcontainer sets PUBLIC_BASE_URL to
// `http://host.docker.internal:3001` so sibling containers (OpenWebUI, Eneo)
// can reach Ladan, but the integration suite asserts canonical `localhost:3001`
// URLs (staged-upload URLs, MCP endpoints). Tests run in-process and never fetch
// this host, so pinning it keeps assertions stable regardless of compose env.
process.env.PUBLIC_BASE_URL = "http://localhost:3001";

// Scrub OAuth env so a developer's local Keycloak config in `.env.local`
// can't leak into the test suite. Each OAuth integration test sets the
// env vars it needs (typically pointed at the in-process mock IdP) inside
// its own `beforeEach`.
delete process.env.OAUTH_ISSUER;
delete process.env.OAUTH_JWKS_URI;
delete process.env.OAUTH_AUDIENCE;
delete process.env.OAUTH_DEFAULT_SCOPES;

// S3 / object storage — tests don't need a real bucket unless they exercise
// the upload pipeline. Default to the dev MinIO instance; integration tests
// that touch files use it directly and can isolate via a per-test prefix.
process.env.S3_ENDPOINT ??= "http://minio:9000";
process.env.S3_REGION ??= "us-east-1";
process.env.S3_BUCKET ??= "ladan";
process.env.S3_ACCESS_KEY_ID ??= "ladan";
process.env.S3_SECRET_ACCESS_KEY ??= "ladan-dev-only";
process.env.S3_FORCE_PATH_STYLE ??= "true";

// URL ingest in tests targets the local fixture HTTP server (loopback).
// Default SSRF behavior would reject those; loosen here. Both flags stay
// off in production — that's the whole point of the guard.
process.env.URL_INGEST_ALLOW_HTTP ??= "true";
process.env.URL_INGEST_ALLOW_PRIVATE_IPS ??= "true";

// Crawler rate limiting is real wall-clock pacing (Crawlee sleeps between
// requests to honour maxRequestsPerMinute). In tests every crawl target is an
// instant loopback fixture, so the production politeness rate (60/min initial,
// 30/min refresh) just adds dead time — a refresh crawl pays ~2 s per page for
// nothing. Lift it suite-wide. Tests that assert specific throttling still set a
// per-source maxRequestsPerMinute, which wins via `source.maxRequestsPerMinute ??`
// in process-run.ts; rate affects pacing only, never crawl results.
process.env.CRAWL_RATE_INITIAL ??= "6000";
process.env.CRAWL_RATE_REFRESH ??= "6000";

// Same story for the SCB provider's API-call pacing: fetch is stubbed in
// tests, so the rate-limit spacing is pure dead time.
process.env.SCB_CALL_SPACING_MS ??= "0";

// Vitest sets NODE_ENV='test' itself; nothing to do here.
