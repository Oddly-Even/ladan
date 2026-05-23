/**
 * Loaded by Vitest BEFORE every test file's imports (`setupFiles` in
 * vitest.config.ts). Sets the env vars our modules read at import time so
 * `src/lib/config.ts`, `src/lib/db/client.ts`, etc. can resolve cleanly.
 *
 * `DATABASE_URL` is overridden by `global-setup.ts` to point at the
 * freshly-created `ladan_test` database.
 */
// Force-override DATABASE_URL so tests can never accidentally hit the dev DB,
// even when compose-env sets it to the dev value.
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://eneo:eneo@postgres:5432/ladan_test";

// Same trick for Redis: route tests to DB index 1 (Redis supports 16 logical
// DBs per instance). The dev worker uses index 0 — without this, a running
// `bun run worker:dev` cancels test-created schedulers via the self-healing
// path (it can't find the test-only crawl_source in its own DB).
process.env.REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://redis:6379/1";

// 32 bytes of 0x01 — fine for tests, never use in prod.
process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 1).toString("base64");
process.env.ADMIN_SECRET ??= "test-admin-secret-not-real-but-long-enough";
process.env.PUBLIC_BASE_URL ??= "http://localhost:3001";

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
process.env.S3_ACCESS_KEY_ID ??= "eneo";
process.env.S3_SECRET_ACCESS_KEY ??= "eneo-dev-only";
process.env.S3_FORCE_PATH_STYLE ??= "true";

// URL ingest in tests targets the local fixture HTTP server (loopback).
// Default SSRF behavior would reject those; loosen here. Both flags stay
// off in production — that's the whole point of the guard.
process.env.URL_INGEST_ALLOW_HTTP ??= "true";
process.env.URL_INGEST_ALLOW_PRIVATE_IPS ??= "true";

// Vitest sets NODE_ENV='test' itself; nothing to do here.
