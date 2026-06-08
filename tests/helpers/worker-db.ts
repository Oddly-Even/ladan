/**
 * Per-worker test isolation for the parallel `integration` Vitest project.
 *
 * That project runs test files across `TEST_WORKERS` forks; Vitest gives each
 * fork a stable 1-based id in `VITEST_POOL_ID` (1..maxWorkers). Each fork gets
 * its own Postgres database (`ladan_test_<k>`) and Redis logical DB (index
 * `<k>`) so files running in parallel never clobber each other's rows — the
 * per-file `TRUNCATE` contract is preserved, just once per namespace.
 * `global-setup.ts` provisions the databases; `setup-env.ts` points each worker
 * at its slice via this module.
 *
 * S3/MinIO needs no per-worker split: every storage key is scoped by a
 * `uuid().defaultRandom()` id (collection / file / mcp-server), so keys are
 * globally unique across workers, and no test performs a bucket-wide scan. The
 * shared `ladan` bucket is therefore collision-free under parallelism.
 */
import os from "node:os";

const DEFAULT_DB_URL = "postgres://ladan:ladan@postgres:5432/ladan_test";
const DEFAULT_REDIS_URL = "redis://redis:6379/1";

/** Default worker count when `TEST_WORKERS` is unset: every core the process can
 * see, less one left for Postgres + the Vitest main process. The integration
 * lane is work-bound and saturates its forks, so this tracks however many CPUs
 * the container is given (raise Docker's CPU allocation and it scales for free).
 * CI still pins `TEST_WORKERS=$(nproc)` explicitly. */
const DEFAULT_WORKERS = Math.max(1, os.availableParallelism() - 1);

/** Number of parallel integration workers. Capped at 15 — Redis exposes logical
 * DBs 0–15 and index 0 is reserved for the dev worker. */
export const WORKER_COUNT = Math.min(
  15,
  Math.max(1, Number(process.env.TEST_WORKERS ?? DEFAULT_WORKERS)),
);

function baseDbUrl(): URL {
  return new URL(process.env.TEST_DATABASE_URL ?? DEFAULT_DB_URL);
}

/** Base database name without any worker suffix, e.g. `ladan_test`. */
export function baseDatabaseName(): string {
  return baseDbUrl().pathname.replace(/^\//, "") || "ladan_test";
}

export function workerDatabaseName(k: number): string {
  return `${baseDatabaseName()}_${k}`;
}

export function workerDatabaseUrl(k: number): string {
  const u = baseDbUrl();
  u.pathname = `/${workerDatabaseName(k)}`;
  return u.toString();
}

export function workerRedisUrl(k: number): string {
  const u = new URL(process.env.TEST_REDIS_URL ?? DEFAULT_REDIS_URL);
  u.pathname = `/${k}`;
  return u.toString();
}

/** This fork's 1-based id; falls back to 1 outside a Vitest pool. */
export function currentWorkerId(): number {
  return Number(process.env.VITEST_POOL_ID ?? "1");
}
