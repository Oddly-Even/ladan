/**
 * Dev orchestrator: watch + rebuild the MCP App view bundles (esbuild) and run
 * `next dev` together, so editing an app's view source refreshes the inlined
 * `ui://` bundle on the next tool render — no second terminal, no restart.
 *
 * The runtime picks up rebuilds because `loadGreetingAppBundle()` re-reads the
 * file when its mtime changes (see src/lib/mcp/tools/apps-demo.ts).
 *
 * Lifecycle: Ctrl+C (SIGINT/SIGTERM) kills Next and disposes the watchers; if
 * Next exits on its own we tear the watchers down too — no orphaned process.
 */
import { spawn } from "node:child_process";
import { context } from "esbuild";

import { MCP_APPS, esbuildOptionsFor } from "./build-mcp-apps";

const contexts = await Promise.all(MCP_APPS.map((app) => context(esbuildOptionsFor(app))));
// Initial build + watch for changes.
await Promise.all(contexts.map((ctx) => ctx.watch()));

const next = spawn("node_modules/.bin/next", ["dev", "--turbo", "-p", "3001", "-H", "0.0.0.0"], {
  stdio: "inherit",
});

let shuttingDown = false;
async function shutdown(code: number): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  await Promise.all(contexts.map((ctx) => ctx.dispose().catch(() => {})));
  process.exit(code);
}

next.on("exit", (code) => void shutdown(code ?? 0));
next.on("error", (err) => {
  console.error("failed to start next dev:", err);
  void shutdown(1);
});
process.on("SIGINT", () => next.kill("SIGINT"));
process.on("SIGTERM", () => next.kill("SIGTERM"));
