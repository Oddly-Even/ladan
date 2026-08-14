#!/usr/bin/env bun
/**
 * Sync `.mcp.json` (the Claude Code / MCP-client config at the repo root)
 * with the MCP servers registered in this Ladan deployment's DB.
 *
 * URLs derive from PUBLIC_BASE_URL, with one rewrite: the devcontainer sets
 * PUBLIC_BASE_URL to `host.docker.internal:3001` so sibling containers
 * (OpenWebUI, Eneo) can reach Ladan, but `.mcp.json` is consumed by
 * host-side MCP clients (Claude Code), where that name does not resolve —
 * the published port makes `localhost` the host-side view of the same
 * server, so `host.docker.internal` is rewritten to `localhost` here.
 *
 * Behavior per server slug:
 *   - already in `.mcp.json` → URL is refreshed from PUBLIC_BASE_URL,
 *     Authorization header is preserved.
 *   - new (api_key-mode)     → mint a fresh mcp-surface api_key (plus the
 *     explicit-only capability for privileged templates), write
 *     `Authorization: Bearer <cleartext>`.
 *   - new (oauth-mode)       → write a TODO placeholder bearer; the OAuth
 *     flow can't be scripted from here.
 *   - new (none-mode)        → write the entry with an empty `headers` map.
 *     No bearer is required by the server.
 *   - in `.mcp.json` but not in DB → warn and keep, unless `--prune` is
 *     passed (then drop the entry).
 *
 * Usage:
 *   bun scripts/sync-mcp-json.ts                # additive sync
 *   bun scripts/sync-mcp-json.ts --prune        # also drop stale entries
 *   bun scripts/sync-mcp-json.ts --file foo.json
 *   bun scripts/sync-mcp-json.ts --dry-run
 */
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { apiKey, service, serviceChannel } from "@/lib/db/schema";
import { listSystemMounts } from "@/lib/mcp/system-mounts";
import { runtimeEndpointFor } from "@/lib/runtime/urls";
import { loadConfig } from "@/lib/config";
import { createApiKey } from "@/lib/auth/api-keys";

type Args = {
  file: string;
  prune: boolean;
  dryRun: boolean;
};

type McpEntry = {
  type: "http";
  url: string;
  headers: Record<string, string>;
};

type McpJson = {
  mcpServers: Record<string, McpEntry>;
};

const BEARER_PLACEHOLDER = "Bearer TODO-paste-the-channel-bearer";

/** The host-side view of an endpoint URL (see the header comment). */
function hostSideUrl(url: string): string {
  const u = new URL(url);
  if (u.hostname === "host.docker.internal") u.hostname = "localhost";
  return u.toString();
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    file: resolve(import.meta.dir, "..", ".mcp.json"),
    prune: false,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--prune") args.prune = true;
    else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--file") args.file = resolve(argv[++i]!);
    else if (a === "--help" || a === "-h") {
      console.log("usage: bun scripts/sync-mcp-json.ts [--prune] [--dry-run] [--file <path>]");
      process.exit(0);
    } else {
      console.error(`unknown arg: ${a}`);
      process.exit(2);
    }
  }
  return args;
}

async function loadExisting(path: string): Promise<McpJson> {
  try {
    const raw = await readFile(path, "utf8");
    const parsed = JSON.parse(raw) as Partial<McpJson>;
    if (!parsed.mcpServers || typeof parsed.mcpServers !== "object") {
      return { mcpServers: {} };
    }
    return { mcpServers: parsed.mcpServers as Record<string, McpEntry> };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { mcpServers: {} };
    }
    throw err;
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const existing = await loadExisting(args.file);

  // The connectable surfaces: the code-registered system mounts on
  // /mcp/{slug}, plus every published service channel's derived runtime
  // endpoint (/mcp/runtime/{channelRef}).
  const mounts = listSystemMounts();
  const channels = await db
    .select({
      channelRef: serviceChannel.channelRef,
      credentialMode: serviceChannel.credentialMode,
      serviceSlug: service.slug,
      revokedAt: apiKey.revokedAt,
    })
    .from(serviceChannel)
    .innerJoin(service, eq(service.id, serviceChannel.serviceId))
    .innerJoin(apiKey, eq(apiKey.id, serviceChannel.apiKeyId));
  const liveChannels = channels.filter((c) => c.revokedAt === null);

  const publicBaseUrl = loadConfig().PUBLIC_BASE_URL;
  const mountUrl = (slug: string) => hostSideUrl(`${publicBaseUrl}/mcp/${slug}`);

  const next: Record<string, McpEntry> = {};
  const minted: string[] = [];
  const refreshed: string[] = [];
  const oauthPlaceholders: string[] = [];
  const openServers: string[] = [];
  const liveKeys = new Set<string>();

  for (const mount of mounts) {
    liveKeys.add(mount.slug);
    const url = mountUrl(mount.slug);
    const prior = existing.mcpServers[mount.slug];
    if (prior) {
      next[mount.slug] = { type: "http", url, headers: prior.headers ?? {} };
      refreshed.push(mount.slug);
      continue;
    }
    if (args.dryRun) {
      next[mount.slug] = {
        type: "http",
        url,
        headers: { Authorization: "Bearer <would-mint-on-real-run>" },
      };
      minted.push(mount.slug);
      continue;
    }
    // The management mount is gated by the explicit-only capability — mint it,
    // or the synced entry's tools resolve to an empty surface.
    const key = await createApiKey({
      name: `mcp.json sync (${mount.slug})`,
      surfaces: ["mcp"],
      ...(mount.slug === "management" ? { capabilities: ["management" as const] } : {}),
    });
    next[mount.slug] = {
      type: "http",
      url,
      headers: { Authorization: `Bearer ${key.cleartext}` },
    };
    minted.push(mount.slug);
  }

  for (const channel of liveChannels) {
    const entryKey = channel.serviceSlug;
    liveKeys.add(entryKey);
    const url = hostSideUrl(runtimeEndpointFor(channel.channelRef));
    const prior = existing.mcpServers[entryKey];
    if (prior) {
      next[entryKey] = { type: "http", url, headers: prior.headers ?? {} };
      refreshed.push(entryKey);
      continue;
    }
    if (channel.credentialMode === "none") {
      next[entryKey] = { type: "http", url, headers: {} };
      openServers.push(entryKey);
      continue;
    }
    // A channel's bearer is bound at publish and never re-revealed — the
    // operator pastes it in (enterprise_oauth channels take per-user tokens).
    next[entryKey] = { type: "http", url, headers: { Authorization: BEARER_PLACEHOLDER } };
    oauthPlaceholders.push(entryKey);
  }

  const stale = Object.keys(existing.mcpServers).filter((slug) => !liveKeys.has(slug));
  for (const slug of stale) {
    if (args.prune) continue;
    next[slug] = existing.mcpServers[slug]!;
  }

  const output: McpJson = { mcpServers: sortKeys(next) };
  const serialized = `${JSON.stringify(output, null, 2)}\n`;

  if (args.dryRun) {
    process.stdout.write(serialized);
  } else {
    await writeFile(args.file, serialized);
  }

  log("refreshed", refreshed);
  log("minted   ", minted);
  log("oauth    ", oauthPlaceholders);
  log("open     ", openServers);
  if (stale.length > 0) {
    if (args.prune) {
      log("pruned   ", stale);
    } else {
      console.warn(
        `warn: ${stale.length} entry/entries in ${args.file} have no matching mcp_server row: ${stale.join(", ")} (pass --prune to drop)`,
      );
    }
  }
  if (oauthPlaceholders.length > 0) {
    console.warn(
      `warn: ${oauthPlaceholders.length} channel entr(y/ies) got a placeholder bearer; paste the channel bearer (or a per-user token for SSO channels).`,
    );
  }
}

function sortKeys(obj: Record<string, McpEntry>): Record<string, McpEntry> {
  const out: Record<string, McpEntry> = {};
  for (const k of Object.keys(obj).sort()) out[k] = obj[k]!;
  return out;
}

function log(label: string, slugs: string[]): void {
  if (slugs.length === 0) return;
  console.log(`${label}: ${slugs.join(", ")}`);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
