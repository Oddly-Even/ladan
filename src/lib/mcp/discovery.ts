/**
 * Server-side progressive tool discovery for unified servers — the MCP-native
 * mirror of the Anthropic Tool Search Tool.
 *
 * When a unified server enables discovery, its `/mcp/{slug}` endpoint exposes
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
import { eq } from "drizzle-orm";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { db } from "@/lib/db/client";
import { mcpServer } from "@/lib/db/schema";
import { redisConnection } from "@/lib/queue/connection";
import type { AppLocale } from "@/i18n/routing";
import { loadConfig } from "@/lib/config";
import { defaultToolTitle } from "@/lib/mcp/i18n/tool-titles";
import { getMcpTemplate } from "./templates/registry";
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

type RegisterTool = McpServer["registerTool"];
type ToolHandle = ReturnType<RegisterTool>;

/**
 * Resolved managed-exposure settings for a unified server, or null when the
 * server exposes its member tools flat. `mode` selects the surface:
 * `"discovery"` (`search_tools`/`load_tools`) or `"code"` (`search_docs`/
 * `run_code`); `pinned` is only used by discovery.
 */
export type DiscoverySettings = { mode: "discovery" | "code"; pinned: string[] };

/**
 * Load the managed-exposure settings for a server, given the calling grant's
 * tool-exposure preference. Two layers, server-forced first:
 *
 *   1. **Server/template-forced** — the row carries `discoveryConfig.enabled`
 *      (code-mode gateways) OR the server's template declares
 *      `discoveryConfig.enabled` (the management template, whose ~80 tools would
 *      otherwise flood `tools/list`). This is intrinsic to the endpoint and wins
 *      regardless of the grant: the row's `discoveryConfig.mode` chooses
 *      discovery vs code (default discovery); templates only ever use discovery.
 *
 *   2. **Grant opt-in** — when the endpoint is otherwise flat and the calling
 *      grant set `toolExposure='discovery'`, put it behind the
 *      `search_tools`/`load_tools` handshake (no pins). This is the per-client
 *      compatibility toggle; a grant cannot turn OFF a server-forced surface.
 *
 * Returns null (flat) when neither layer applies. `grantExposure` is null for
 * oauth/none callers and the operator playground (no resolved api_key) — those
 * fall back to layer 1 only, preserving the prior behavior.
 */
export async function loadDiscoverySettings(
  serverId: string,
  grantExposure: "flat" | "discovery" | "code" | null = null,
): Promise<DiscoverySettings | null> {
  const [row] = await db
    .select({ templateId: mcpServer.templateId })
    .from(mcpServer)
    .where(eq(mcpServer.id, serverId))
    .limit(1);
  if (!row) return null;
  // A template can intrinsically force a managed surface (the management
  // template's ~80 tools sit behind discovery).
  if (row.templateId) {
    const template = getMcpTemplate(row.templateId);
    if (template?.discoveryConfig?.enabled)
      return { mode: "discovery", pinned: template.discoveryConfig.pinned ?? [] };
  }
  // Otherwise-flat endpoint: the grant can opt into a managed surface —
  // `discovery` (search_tools/load_tools) or `code` (search_docs/run_code, the
  // code-mode engine). `pinned` is unused for a grant-driven surface.
  if (grantExposure === "discovery") return { mode: "discovery", pinned: [] };
  if (grantExposure === "code") return { mode: "code", pinned: [] };
  return null;
}

/**
 * Register a unified server's tools behind the discovery surface: member tools
 * are registered but hidden (disabled) unless pinned or already loaded for the
 * session; the `search_tools` + `load_tools` meta-tools stay visible.
 */
export async function registerUnifiedServerWithDiscovery(
  server: McpServer,
  memberTools: ToolDefinition[],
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

  // Capture each member tool's handle by intercepting `registerTool`. The SDK's
  // `registerTool` is overloaded, so (like `instrument.ts`) we erase its type at
  // the patch site and trust the runtime contract: every overload ends `…, cb)`
  // and returns a handle. This wraps the already-OTel-instrumented method, so
  // member callbacks stay traced.
  type Variadic = (...args: unknown[]) => unknown;
  const handles = new Map<string, ToolHandle>();
  const instrumented = (server.registerTool as unknown as Variadic).bind(server);
  const capturing: Variadic = (...args: unknown[]) => {
    const handle = instrumented(...args) as ToolHandle;
    handles.set(args[0] as string, handle);
    return handle;
  };

  (server as unknown as { registerTool: Variadic }).registerTool = capturing;
  for (const tool of memberTools) tool.register(server);
  (server as unknown as { registerTool: Variadic }).registerTool = instrumented;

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
