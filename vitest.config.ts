import { defineConfig, configDefaults } from "vitest/config";

import { WORKER_COUNT } from "./tests/helpers/worker-db";

// Vite-level config shared by every project. Projects do NOT inherit the
// root-level `resolve`/`optimizeDeps`/`ssr`, so it has to be repeated per
// project. The zod note: zod v4's main entry uses `import * as z + export
// { z }`, which Vite's dep optimizer mishandles (leaving the named `z`
// import undefined under Vitest). Excluding zod from pre-bundling routes the
// import through Vite's SSR loader, which preserves the namespace shape.
const viteShared = {
  // Vitest 4 / Vite 7 resolve `@/*` etc. from tsconfig.json natively — no
  // `vite-tsconfig-paths` plugin needed.
  resolve: { tsconfigPaths: true },
  optimizeDeps: { exclude: ["zod"] },
  ssr: { noExternal: ["zod"] },
};

// Test-level config shared by every project.
const testShared = {
  // Never glob into agent git worktrees under `.claude/worktrees/**` — they are
  // stale checkouts at other commits and, running against the shared test DB,
  // collide with the real suite. (test.exclude replaces the defaults, so
  // re-include them.)
  exclude: [...configDefaults.exclude, "**/.claude/**"],
  // Sets the env vars our modules read at import time. Harmless for the pure
  // `unit` project (it sets env but never connects); essential for `integration`.
  // setup-auth-cache resets the in-process bearer-auth cache between tests —
  // raw-SQL TRUNCATEs bypass the cache's invalidation hooks.
  setupFiles: ["./tests/setup-env.ts", "./tests/setup-auth-cache.ts"],
  testTimeout: 60_000,
  hookTimeout: 60_000,
};

export default defineConfig({
  test: {
    projects: [
      {
        ...viteShared,
        test: {
          ...testShared,
          name: "unit",
          // Vitest 4 refuses to schedule two projects that have different
          // `maxWorkers` under the same `sequence.groupOrder` (default 0). The
          // integration project pins `maxWorkers: WORKER_COUNT`, so the two
          // diverge — give each a distinct group order. Lower runs first, so the
          // fast unit lane leads.
          sequence: { groupOrder: 0 },
          // Pure logic + a few in-process HTTP fixture servers — no Postgres,
          // Redis, or MinIO, so no globalSetup and nothing to serialize. Files
          // still fan out across forks (fileParallelism is on by default);
          // `isolate: false` keeps Vitest from tearing down each file's module
          // context, which is both cheaper and required by the codemode QuickJS
          // sandbox — a per-file `JS_FreeRuntime` aborts on its
          // intentionally-aborted runtime (codemode-executor.test.ts).
          include: ["tests/unit/**/*.test.ts", "src/**/*.test.ts"],
          isolate: false,
        },
      },
      {
        ...viteShared,
        test: {
          ...testShared,
          name: "integration",
          // Distinct group order from `unit` (see note there); runs after it.
          sequence: { groupOrder: 1 },
          include: ["tests/integration/**/*.test.ts"],
          // Provisions one ladan_test_<k> database per worker once per run; see
          // tests/global-setup.ts.
          globalSetup: ["./tests/global-setup.ts"],
          // Files fan out across `WORKER_COUNT` forks. Each fork owns its own
          // database + Redis index (tests/setup-env.ts + tests/helpers/worker-db.ts),
          // and a fork runs one file at a time, so no two files ever hit the
          // same DB concurrently — the per-file TRUNCATE contract holds within
          // each namespace. `isolate: true` gives each file a fresh module
          // context: with files distributed unpredictably across forks, the
          // old serial `isolate: false` let module-level singletons (e.g. tool
          // registries) leak between files that happened to share a fork.
          pool: "forks",
          maxWorkers: WORKER_COUNT,
          isolate: true,
          fileParallelism: true,
          // A small retry budget for the parallel lane only. Every test here
          // passes deterministically in isolation and when run serially; the
          // residual ~1-in-800 flake is transient timing under CPU contention
          // (e.g. an in-memory MCP roundtrip that occasionally times out when
          // all forks are saturated), not a product bug. A retry re-runs the
          // test's beforeEach (fresh DB state), so a true failure still fails
          // all attempts. The unit lane gets no retry — it must stay
          // deterministic.
          retry: 2,
        },
      },
    ],
  },
});
