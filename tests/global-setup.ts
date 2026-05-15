/**
 * Vitest globalSetup — runs once per test run.
 *
 * Provisions a clean `eneo_knowledge_test` database in the dev container's
 * Postgres, runs migrations against it, and tears it down afterwards.
 * Cheaper than spinning a fresh testcontainer per run (which adds ~5-10s
 * for image pull/start even when cached) — the dev-container Postgres is
 * already up.
 */
import { execSync } from "node:child_process";
import postgres from "postgres";

const ADMIN_DB =
  process.env.ADMIN_DATABASE_URL ?? "postgres://eneo:eneo@postgres:5432/eneo_knowledge";
const TEST_DB =
  process.env.TEST_DATABASE_URL ?? "postgres://eneo:eneo@postgres:5432/eneo_knowledge_test";

export default async function globalSetup(): Promise<() => Promise<void>> {
  const admin = postgres(ADMIN_DB, { max: 1 });
  try {
    // Terminate any pre-existing sessions on the test DB so DROP doesn't block.
    await admin`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'eneo_knowledge_test' AND pid <> pg_backend_pid()`;
    await admin`DROP DATABASE IF EXISTS eneo_knowledge_test`;
    await admin`CREATE DATABASE eneo_knowledge_test`;
  } finally {
    await admin.end({ timeout: 1 });
  }

  // Run drizzle migrations + CREATE EXTENSION against the new DB.
  execSync("bun src/lib/db/migrate.ts", {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: TEST_DB },
  });

  // Teardown
  return async () => {
    const a = postgres(ADMIN_DB, { max: 1 });
    try {
      await a`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'eneo_knowledge_test' AND pid <> pg_backend_pid()`;
      await a`DROP DATABASE IF EXISTS eneo_knowledge_test`;
    } finally {
      await a.end({ timeout: 1 });
    }
  };
}
