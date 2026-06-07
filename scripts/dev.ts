/**
 * Dev orchestrator: run `next dev`, and — only when working on an MCP App view —
 * also watch + rebuild the `ui://` view bundles (esbuild) in the same process.
 *
 * The MCP App bundles are off by default: most sessions don't touch them, and
 * building all four on every `bun run dev` is wasted startup work. Opt in with
 * `DEV_MCP_APPS=1 bun run dev` to watch+rebuild them here (the runtime re-reads a
 * bundle when its mtime changes — see src/lib/mcp/tools/apps-demo.ts), or run the
 * standalone `bun run build:mcp-apps:watch` in a second terminal. For a one-off
 * build before exercising an app, `bun run build:mcp-apps`.
 *
 * Lifecycle: Ctrl+C (SIGINT/SIGTERM) kills Next and disposes any watchers; if
 * Next exits on its own we tear the watchers down too — no orphaned process.
 */
import { spawn } from "node:child_process";
import { context, type BuildContext } from "esbuild";

import { MCP_APPS, esbuildOptionsFor } from "./build-mcp-apps";

const contexts: BuildContext[] = [];
if (process.env.DEV_MCP_APPS === "1") {
  contexts.push(...(await Promise.all(MCP_APPS.map((app) => context(esbuildOptionsFor(app))))));
  await Promise.all(contexts.map((ctx) => ctx.watch())); // initial build + watch
} else {
  console.log(
    "[dev] MCP App bundles skipped — DEV_MCP_APPS=1 to watch them here, or `bun run build:mcp-apps:watch`.",
  );
}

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
