import { defineConfig, configDefaults } from "vitest/config";

export default defineConfig({
  resolve: {
    // Vitest 4 / Vite 7 resolve `@/*` etc. from tsconfig.json natively —
    // no `vite-tsconfig-paths` plugin needed.
    tsconfigPaths: true,
  },
  // Zod v4's main entry uses `import * as z + export { z }` which Vite's
  // dep optimizer mishandles, leaving the named `z` import undefined under
  // Vitest. Excluding zod from pre-bundling routes the import through Vite's
  // SSR loader, which preserves the namespace shape.
  optimizeDeps: { exclude: ["zod"] },
  ssr: { noExternal: ["zod"] },
  test: {
    // Never glob into agent git worktrees under `.claude/worktrees/**` — they
    // are stale checkouts at other commits and, running against the shared test
    // DB, collide with the real suite. (test.exclude replaces the defaults, so
    // re-include them.)
    exclude: [...configDefaults.exclude, "**/.claude/**"],
    globalSetup: ["./tests/global-setup.ts"],
    setupFiles: ["./tests/setup-env.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Test files share the test database + redis DB index, so concurrent
    // execution would clobber each other (TRUNCATE in one file deletes
    // FK-referenced rows the other file just inserted). Three switches in
    // Vitest 4 (poolOptions.forks.singleFork was removed — replaced by the
    // top-level `maxWorkers` + `isolate` pair, per the v4 migration guide):
    //
    //   - `maxWorkers: 1`        → one fork process, no parallel workers.
    //   - `isolate: false`       → don't recreate context per test file
    //     (the singleFork equivalent — cheaper, shared module graph).
    //   - `fileParallelism: false` → that one process runs FILES sequentially,
    //     not interleaved via async concurrency.
    //
    // Serial is fast enough — wall-clock is dominated by the preview's
    // intentional 20-second timeout-handling test.
    maxWorkers: 1,
    isolate: false,
    fileParallelism: false,
  },
});
