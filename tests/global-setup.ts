/**
 * Vitest globalSetup — runs once per test run.
 *
 * Provisions a clean `ladan_test` database in the dev container's
 * Postgres, runs migrations against it, and tears it down afterwards.
 */
import { execSync } from "node:child_process";
import postgres from "postgres";

const ADMIN_DB = process.env.ADMIN_DATABASE_URL ?? "postgres://ladan:ladan@postgres:5432/ladan";
const TEST_DB = process.env.TEST_DATABASE_URL ?? "postgres://ladan:ladan@postgres:5432/ladan_test";

// `DROP DATABASE IF EXISTS` on a missing DB emits a NOTICE; silence it so
// the test run starts clean. Matches the filter in src/lib/db/client.ts.
const silentNotices = {
  onnotice: (notice: { severity?: string; severity_local?: string }) => {
    if (notice.severity !== "NOTICE" && notice.severity_local !== "NOTICE") {
      console.warn(notice);
    }
  },
};

export default async function globalSetup(): Promise<() => Promise<void>> {
  const admin = postgres(ADMIN_DB, { max: 1, ...silentNotices });
  try {
    // Terminate any pre-existing sessions on the test DB so DROP doesn't block.
    await admin`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'ladan_test' AND pid <> pg_backend_pid()`;
    await admin`DROP DATABASE IF EXISTS ladan_test`;
    await admin`CREATE DATABASE ladan_test`;
  } finally {
    await admin.end({ timeout: 1 });
  }

  // Run drizzle migrations + CREATE EXTENSION against the new DB.
  execSync("bun src/lib/db/migrate.ts", {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: TEST_DB },
  });

  // Build the MCP App view bundles (gitignored) so tests that serve a `ui://`
  // resource or mount its bundle have a fresh artifact.
  execSync("bun scripts/build-mcp-apps.ts", { stdio: "inherit" });

  // Teardown
  return async () => {
    const a = postgres(ADMIN_DB, { max: 1, ...silentNotices });
    try {
      await a`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'ladan_test' AND pid <> pg_backend_pid()`;
      await a`DROP DATABASE IF EXISTS ladan_test`;
    } finally {
      await a.end({ timeout: 1 });
    }
  };
}
