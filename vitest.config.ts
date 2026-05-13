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
  },
});
