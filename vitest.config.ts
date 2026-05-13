import { defineConfig } from "vitest/config";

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
    globalSetup: ["./tests/global-setup.ts"],
    setupFiles: ["./tests/setup-env.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Test files share the test database + redis DB index, so concurrent
    // execution would clobber each other (TRUNCATE in one file deletes
    // FK-referenced rows the other file just inserted). Two switches needed:
    //
    //   - `pool: "forks"` + `singleFork: true`  → all tests in ONE OS process
    //     (cheaper, no per-file fork startup).
    //   - `fileParallelism: false`              → that one process runs the
    //     test FILES one at a time, not interleaved via async concurrency.
    //
    // Serial is fast enough — wall-clock is dominated by the preview's
    // intentional 20-second timeout-handling test.
    pool: "forks",
    // `poolOptions` is typed under `vitest/node` but not re-exported on the
    // narrower `vitest/config` InlineConfig type Vitest 4 surfaces. Cast.
    ...({ poolOptions: { forks: { singleFork: true } } } as Record<string, unknown>),
    fileParallelism: false,
  },
});
