/**
 * Server-side progressive tool discovery — the MCP-native
 * mirror of the Anthropic Tool Search Tool.
 *
 * When a server enables discovery, its `/mcp/{slug}` endpoint exposes
 * only two meta-tools (`search_tools` + `load_tools`) plus any pinned tools;
 * every other member tool is registered but `disable()`d, so it stays out of
 * `tools/list` until the model loads it. `search_tools` ranks the hidden
 * catalog (BM25 over name + description + argument names) and returns the most
 * relevant entries; `load_tools` activates them — `enable()`ing the handle
 * (the SDK emits `notifications/tools/list_changed`) and recording the choice
 * in Redis keyed by `Mcp-Session-Id` so it survives the stateless reconstitute
 * path that OAuth servers take.
 *
 * The Redis loaded-set is what makes discovery work across all auth modes: the
 * hot (api_key/none) instance enables handles live on a long-lived McpServer,
 * while the per-request OAuth rebuild can't — it reads the loaded-set at build
 * time and pre-enables the previously-loaded tools instead.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { redisConnection } from "@/lib/queue/connection";
import type { AppLocale } from "@/i18n/routing";
import { loadConfig } from "@/lib/config";
import { defaultToolTitle } from "@/lib/mcp/i18n/tool-titles";
import type { ToolHandle } from "./exposure";
import type { ToolDefinition } from "./types";
import { type CatalogEntry, bm25, buildCatalog } from "./catalog-rank";

/** Matches the route handler's session idle TTL so loaded-sets age out together. */
const LOADED_TTL_SECONDS = 60 * 60;

function loadedSetKey(serverId: string, sessionId: string): string {
  return `mcp:disc:${serverId}:${sessionId}`;
}

async function readLoadedSet(serverId: string, sessionId: string): Promise<Set<string>> {
  const members = await redisConnection().smembers(loadedSetKey(serverId, sessionId));
  return new Set(members);
}

async function recordLoaded(serverId: string, sessionId: string, names: string[]): Promise<void> {
  if (names.length === 0) return;
  const key = loadedSetKey(serverId, sessionId);
  const r = redisConnection();
  await r.sadd(key, ...names);
  await r.expire(key, LOADED_TTL_SECONDS);
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

/**
 * Put already-registered member tools behind the discovery surface: every
 * handle not pinned or previously loaded for the session is hidden
 * (disabled), and the `search_tools` + `load_tools` meta-tools are registered
 * visible. The handle map comes from `captureMemberTools` in `exposure.ts`,
 * which wraps the already-OTel-instrumented `registerTool` so member
 * callbacks stay traced.
 */
export async function registerDiscoveryMetaTools(
  server: McpServer,
  memberTools: ToolDefinition[],
  handles: Map<string, ToolHandle>,
  opts: {
    pinned: string[];
    serverId: string;
    sessionId: string | undefined;
    /** Deployment locale for the meta-tool titles; falls back to MCP_DEFAULT_LOCALE. */
    locale?: AppLocale;
  },
): Promise<void> {
  const locale = opts.locale ?? loadConfig().MCP_DEFAULT_LOCALE;
  const pinned = new Set(opts.pinned);
  const catalog = buildCatalog(memberTools);

  // Active = pinned ∪ the session's previously-loaded set (Redis). Everything
  // else starts hidden. On the hot path `sessionId` is undefined at build
  // (the id is minted during `initialize`), so only pinned show until the
  // model calls `load_tools`; the reconstitute path knows the id and restores.
  const loaded =
    opts.sessionId !== undefined
      ? await readLoadedSet(opts.serverId, opts.sessionId)
      : new Set<string>();
  for (const [name, handle] of handles) {
    if (!pinned.has(name) && !loaded.has(name)) handle.disable();
  }

  registerSearchTool(server, catalog, locale);
  registerLoadTool(server, catalog, handles, opts.serverId, locale);
}

function registerSearchTool(server: McpServer, catalog: CatalogEntry[], locale: AppLocale): void {
  server.registerTool(
    "search_tools",
    {
      title: defaultToolTitle("search_tools", locale) ?? "Search tools",
      description:
        "Search this server's tool catalog by keyword and get back the names and descriptions of the most relevant tools. Many of this server's tools are hidden until you load them: call this first to discover what is available, then call `load_tools` with the names you want before invoking them.",
      inputSchema: {
        query: z
          .string()
          .max(200)
          .optional()
          .describe(
            "Keywords describing the capability you need, e.g. 'summarize a pdf'. Omit or leave empty to browse all available tools.",
          ),
      },
    },
    async ({ query }: { query?: string }) => {
      const trimmed = (query ?? "").trim();
      // Keep discovery lean: never dump the catalog. An empty query returns a
      // nudge (with the tool count) to search by keyword; a non-matching query
      // says so without claiming the server has none — both keep the model from
      // concluding "this server has no tools" and giving up.
      if (!trimmed) {
        return {
          content: [
            {
              type: "text" as const,
              text: `This server exposes ${catalog.length} tool(s), hidden until loaded. Search with keywords describing what you need (e.g. "search knowledge", "summarize a file") to find the right ones, then call load_tools.`,
            },
          ],
        };
      }
      const hits = bm25(trimmed, catalog);
      if (hits.length === 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `No tool matched "${trimmed}". This server has ${catalog.length} tool(s) — try broader or different keywords.`,
            },
          ],
        };
      }
      const body = hits.map((h) => `- ${h.name}: ${h.description}`).join("\n");
      return {
        content: [
          {
            type: "text" as const,
            text: `Found ${hits.length} tool(s) for "${trimmed}". Call load_tools with the names you want, then invoke them:\n${body}`,
          },
        ],
      };
    },
  );
}

function registerLoadTool(
  server: McpServer,
  catalog: CatalogEntry[],
  handles: Map<string, ToolHandle>,
  serverId: string,
  locale: AppLocale,
): void {
  const known = new Set(catalog.map((c) => c.name));
  server.registerTool(
    "load_tools",
    {
      title: defaultToolTitle("load_tools", locale) ?? "Load tools",
      description:
        "Activate one or more tools by exact name (from search_tools) so they appear in the tool list and become callable. Call this before invoking a tool that isn't yet listed.",
      inputSchema: {
        names: z
          .array(z.string())
          .min(1)
          .describe("Exact tool names to activate, as returned by search_tools."),
      },
    },
    async ({ names }: { names: string[] }, extra: { sessionId?: string }) => {
      const valid = names.filter((n) => known.has(n));
      const unknown = names.filter((n) => !known.has(n));
      for (const name of valid) handles.get(name)?.enable();
      if (extra.sessionId && valid.length > 0) {
        await recordLoaded(serverId, extra.sessionId, valid);
      }
      const parts: string[] = [];
      if (valid.length > 0) parts.push(`Activated: ${valid.join(", ")}. They are now callable.`);
      if (unknown.length > 0) parts.push(`Unknown name(s) ignored: ${unknown.join(", ")}.`);
      return {
        content: [{ type: "text" as const, text: parts.join(" ") || "No tools activated." }],
      };
    },
  );
}
