/**
 * Bundles each MCP App's View entry (the code that runs inside the host's
 * sandboxed iframe) into a single self-contained IIFE, written to that app's
 * `generated/bundle.js`. The `ui://` resource handler inlines this string.
 *
 * Reused in three places:
 *   - `bun run build:mcp-apps` (one-shot) and the test global-setup,
 *   - `prebuild` (so `bun run build` produces bundles for prod),
 *   - `scripts/dev.ts`, which imports `MCP_APPS` + `esbuildOptionsFor` and
 *     runs them under `esbuild.context().watch()` alongside `next dev`.
 *
 * esbuild (not Bun.build) so the IIFE runs in any JS runtime, including jsdom
 * under Vitest's Node workers: esbuild emits a `__require` stub that only
 * throws if a dynamic require is actually invoked, whereas Bun's browser IIFE
 * leaves the reference undefined and throws on load.
 */
import { build, context, type BuildOptions, type Plugin } from "esbuild";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type McpApp = { name: string; entry: string };

export const MCP_APPS: McpApp[] = [
  { name: "search-results", entry: "src/mcp-apps/search-results/entry.ts" },
  { name: "transcript-viewer", entry: "src/mcp-apps/transcript-viewer/entry.ts" },
  { name: "ask-user", entry: "src/mcp-apps/ask-user/entry.ts" },
  { name: "tabular-results", entry: "src/mcp-apps/tabular-results/entry.ts" },
  { name: "chart", entry: "src/mcp-apps/chart/entry.ts" },
  { name: "dataportal-browser", entry: "src/mcp-apps/dataportal-browser/entry.ts" },
  { name: "scope-card", entry: "src/mcp-apps/scope-card/entry.ts" },
  { name: "lineage-graph", entry: "src/mcp-apps/lineage-graph/entry.ts" },
  { name: "citations-panel", entry: "src/mcp-apps/citations-panel/entry.ts" },
];

function outPathFor(app: McpApp): string {
  return `src/mcp-apps/${app.name}/generated/bundle.js`;
}

/**
 * Writes the bundle on every successful build (one-shot and watch rebuilds),
 * guarding against a literal `</script>` that would break out of the inlined
 * `<script>`. Throwing surfaces as a build error: it rejects `build()` for the
 * one-shot path and is reported (without crashing) by `context().watch()`.
 */
function writeBundlePlugin(app: McpApp): Plugin {
  return {
    name: "write-mcp-app-bundle",
    setup(b) {
      b.onEnd((result) => {
        if (result.errors.length > 0) return;
        const code = result.outputFiles?.[0]?.text;
        if (code === undefined) return;
        if (/<\/script/i.test(code)) {
          throw new Error(
            `bundle for ${app.name} contains a literal </script> — cannot inline safely`,
          );
        }
        const outPath = outPathFor(app);
        mkdirSync(dirname(outPath), { recursive: true });
        writeFileSync(outPath, code);
        console.log(`built ${app.name}: ${code.length} bytes`);
      });
    },
  };
}

export function esbuildOptionsFor(app: McpApp): BuildOptions {
  return {
    entryPoints: [app.entry],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["es2020"],
    minify: true,
    write: false,
    plugins: [writeBundlePlugin(app)],
  };
}

if (import.meta.main) {
  if (process.argv.includes("--watch")) {
    const contexts = await Promise.all(MCP_APPS.map((app) => context(esbuildOptionsFor(app))));
    await Promise.all(contexts.map((ctx) => ctx.watch()));
    console.log("watching MCP app bundles for changes…");
    await new Promise<never>(() => {});
  } else {
    try {
      await Promise.all(MCP_APPS.map((app) => build(esbuildOptionsFor(app))));
    } catch {
      process.exit(1);
    }
  }
}
