/**
 * Bundles each MCP App's View entry (the code that runs inside the host's
 * sandboxed iframe) into a single self-contained IIFE, written to that app's
 * `generated/bundle.js`. The `ui://` resource handler inlines this string.
 *
 * Run via `bun run build:mcp-apps`. The output is gitignored and rebuilt by
 * the test global-setup, so tests and dev always have a fresh bundle.
 *
 * esbuild (not Bun.build) is used so the bundle runs in any JS runtime,
 * including jsdom under Vitest's Node workers: esbuild emits a `__require`
 * stub that only throws if a dynamic require is actually invoked, whereas
 * Bun's browser IIFE leaves the reference undefined and throws on load.
 */
import { build } from "esbuild";

const APPS = [{ name: "greeting-card", entry: "src/mcp-apps/greeting-card/entry.ts" }] as const;

for (const app of APPS) {
  const result = await build({
    entryPoints: [app.entry],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["es2020"],
    minify: true,
    write: false,
  });
  const code = result.outputFiles[0]!.text;
  // The bundle is inlined into a <script> in the served HTML; a literal
  // </script> in the bundle would break out of it.
  if (/<\/script/i.test(code)) {
    console.error(`bundle for ${app.name} contains a literal </script> — cannot inline safely`);
    process.exit(1);
  }
  await Bun.write(`src/mcp-apps/${app.name}/generated/bundle.js`, code);
  console.log(`built ${app.name}: ${code.length} bytes`);
}
