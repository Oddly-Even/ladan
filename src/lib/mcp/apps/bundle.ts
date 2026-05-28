/**
 * Shared loader for compiled MCP App view bundles. Each app's View entry is
 * bundled (esbuild, see scripts/build-mcp-apps.ts) into
 * `src/mcp-apps/<name>/generated/bundle.js`; this reads that artifact for
 * inlining into the app's `ui://` resource HTML.
 *
 * Cached by file mtime so a dev rebuild (via scripts/dev.ts) is picked up on
 * the next call without a server restart, while repeated reads stay cheap.
 * Only reached on dev/test or for opted-in servers; throws a clear message if
 * the artifact is missing.
 */
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

export { RESOURCE_MIME_TYPE as MCP_APP_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";

const cache = new Map<string, { mtimeMs: number; code: string }>();

function bundlePathFor(appName: string): string {
  return path.join(process.cwd(), "src/mcp-apps", appName, "generated/bundle.js");
}

export function loadAppBundle(appName: string): string {
  const bundlePath = bundlePathFor(appName);
  let mtimeMs: number;
  try {
    mtimeMs = statSync(bundlePath).mtimeMs;
  } catch {
    throw new Error(`mcp app bundle missing at ${bundlePath} — run \`bun run build:mcp-apps\``);
  }
  const cached = cache.get(appName);
  if (!cached || cached.mtimeMs !== mtimeMs) {
    const entry = { mtimeMs, code: readFileSync(bundlePath, "utf8") };
    cache.set(appName, entry);
    return entry.code;
  }
  return cached.code;
}
