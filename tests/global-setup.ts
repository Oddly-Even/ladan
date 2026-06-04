/**
 * Vitest globalSetup for the `integration` project — runs once per test run.
 *
 * Provisions one clean `ladan_test_<k>` database per parallel worker
 * (`k ∈ 1..WORKER_COUNT`) in the dev container's Postgres. To avoid running the
 * full migration set N times, it migrates worker 1's database and clones the
 * rest with `CREATE DATABASE … TEMPLATE` (a fast file copy that also carries
 * the installed extensions). Tears every worker DB down afterwards.
 */
import { execSync } from "node:child_process";
import postgres from "postgres";

import {
  WORKER_COUNT,
  baseDatabaseName,
  workerDatabaseName,
  workerDatabaseUrl,
} from "./helpers/worker-db";

const ADMIN_DB = process.env.ADMIN_DATABASE_URL ?? "postgres://ladan:ladan@postgres:5432/ladan";

// `DROP DATABASE IF EXISTS` on a missing DB emits a NOTICE; silence it so
// the test run starts clean. Matches the filter in src/lib/db/client.ts.
const silentNotices = {
  onnotice: (notice: { severity?: string; severity_local?: string }) => {
    if (notice.severity !== "NOTICE" && notice.severity_local !== "NOTICE") {
      console.warn(notice);
    }
  },
};

type Admin = ReturnType<typeof postgres>;

/** Terminate sessions on `db` then drop it. */
async function dropDatabase(admin: Admin, db: string): Promise<void> {
  await admin`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ${db} AND pid <> pg_backend_pid()`;
  await admin.unsafe(`DROP DATABASE IF EXISTS "${db}"`);
}

/** Drop every `ladan_test_%` database — self-heals leftovers from a prior run
 * (e.g. one with a higher WORKER_COUNT). */
async function dropAllWorkerDatabases(admin: Admin): Promise<void> {
  const base = baseDatabaseName();
  const rows = await admin<{ datname: string }[]>`
    SELECT datname FROM pg_database WHERE datname LIKE ${base + "_%"}
  `;
  for (const { datname } of rows) await dropDatabase(admin, datname);
}

export default async function globalSetup(): Promise<() => Promise<void>> {
  const admin = postgres(ADMIN_DB, { max: 1, ...silentNotices });
  try {
    await dropAllWorkerDatabases(admin);

    // Worker 1: create + migrate. The other workers clone it.
    const w1 = workerDatabaseName(1);
    await admin.unsafe(`CREATE DATABASE "${w1}"`);
    execSync("bun src/lib/db/migrate.ts", {
      stdio: "inherit",
      env: { ...process.env, DATABASE_URL: workerDatabaseUrl(1) },
    });

    // Workers 2..N: clone the migrated template (carries schema + extensions).
    for (let k = 2; k <= WORKER_COUNT; k++) {
      // TEMPLATE requires no active sessions on the source.
      await admin`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ${w1} AND pid <> pg_backend_pid()`;
      await admin.unsafe(`CREATE DATABASE "${workerDatabaseName(k)}" TEMPLATE "${w1}"`);
    }
  } finally {
    await admin.end({ timeout: 1 });
  }

  // Build the MCP App view bundles (gitignored) so tests that serve a `ui://`
  // resource or mount its bundle have a fresh artifact.
  execSync("bun scripts/build-mcp-apps.ts", { stdio: "inherit" });

  // Teardown
  return async () => {
    const a = postgres(ADMIN_DB, { max: 1, ...silentNotices });
    try {
      await dropAllWorkerDatabases(a);
    } finally {
      await a.end({ timeout: 1 });
    }
  };
}
