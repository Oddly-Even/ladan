/**
 * Loaded by Vitest BEFORE every test file's imports (`setupFiles` in
 * vitest.config.ts). Sets the env vars our modules read at import time so
 * `src/lib/config.ts`, `src/lib/db/client.ts`, etc. can resolve cleanly.
 *
 * `DATABASE_URL` is overridden by `global-setup.ts` to point at the
 * freshly-created `eneo_knowledge_test` database.
 */
// Force-override DATABASE_URL so tests can never accidentally hit the dev DB,
// even when compose-env sets it to the dev value.
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://eneo:eneo@postgres:5432/eneo_knowledge_test";
process.env.REDIS_URL ??= "redis://redis:6379";

// 32 bytes of 0x01 — fine for tests, never use in prod.
process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 1).toString("base64");
process.env.ADMIN_SECRET ??= "test-admin-secret-not-real-but-long-enough";
process.env.PUBLIC_BASE_URL ??= "http://localhost:3000";
// Vitest sets NODE_ENV='test' itself; nothing to do here.
