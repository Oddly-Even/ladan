/**
 * Tool-exposure resolution for `/mcp/{slug}`. Exposure is a connect-time
 * client choice carried in the endpoint URL (`?tools=flat,code`), not a
 * stored grant setting: `run_code` and the discovery handshake call the same
 * member tools under the same grant ceiling, so which surface the client sees
 * is presentation, not authorization.
 *
 *   - `flat` — member tools registered individually (the default).
 *   - `discovery` — members hidden behind `search_tools`/`load_tools`
 *     (see `discovery.ts`).
 *   - `code` — `search_docs`/`run_code` over the QuickJS sandbox
 *     (see `code-mode.ts`).
 *
 * Valid combinations are any non-empty subset except `flat`+`discovery`
 * (flat lists everything; discovery's contract is that members stay hidden
 * until loaded). With no param, a template whose `discoveryConfig.enabled`
 * is set (management, openwebui-models) defaults to discovery with its pins;
 * everything else defaults to flat. An explicit param always wins.
 */
import { eq } from "drizzle-orm";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { db } from "@/lib/db/client";
import { mcpServer } from "@/lib/db/schema";
import { getMcpTemplate } from "./templates/registry";
import type { ToolDefinition } from "./types";

export const EXPOSURE_MODES = ["flat", "discovery", "code"] as const;
export type ExposureMode = (typeof EXPOSURE_MODES)[number];

/**
 * The managed-exposure meta-tools. They carry no MCP annotations (they're
 * surface plumbing, not member tools), so callers classifying tools by
 * `readOnlyHint` must exclude them by name.
 */
export const META_TOOL_NAMES: ReadonlySet<string> = new Set([
  "search_tools",
  "load_tools",
  "search_docs",
  "run_code",
]);

export type ExposureSettings = {
  /** Canonically ordered, deduplicated modes — never empty. */
  modes: ExposureMode[];
  /** Tools visible without `load_tools`; only meaningful when discovery is on. */
  pinned: string[];
};

export type ParsedToolsParam =
  | { ok: true; modes: ExposureMode[] | null }
  | { ok: false; reason: string };

/**
 * Parse the `?tools=` query value. `null` (param absent) is valid and means
 * "server default". Tokens are matched exactly (lowercase); duplicates are
 * tolerated; the result is canonically ordered. A present-but-invalid value
 * is an error — the route 400s instead of silently falling back, so a typo
 * can't quietly downgrade a client to flat.
 */
export function parseToolsParam(raw: string | null): ParsedToolsParam {
  if (raw === null) return { ok: true, modes: null };
  const tokens = raw
    .split(",")
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  if (tokens.length === 0) {
    return {
      ok: false,
      reason: "tools must be a comma-separated subset of: flat, discovery, code",
    };
  }
  const set = new Set<ExposureMode>();
  for (const token of tokens) {
    if (!(EXPOSURE_MODES as readonly string[]).includes(token)) {
      return {
        ok: false,
        reason: `unknown tools mode "${token}" — valid modes: flat, discovery, code`,
      };
    }
    set.add(token as ExposureMode);
  }
  if (set.has("flat") && set.has("discovery")) {
    return {
      ok: false,
      reason:
        "flat and discovery are mutually exclusive — flat lists every tool, discovery hides them behind search_tools/load_tools",
    };
  }
  return { ok: true, modes: EXPOSURE_MODES.filter((m) => set.has(m)) };
}

/**
 * Stable string for cache keys (the route's session map): `""` for the
 * server default, else the canonical comma-joined form.
 */
export function exposureCacheKey(modes: ExposureMode[] | null): string {
  if (modes === null) return "";
  return EXPOSURE_MODES.filter((m) => modes.includes(m)).join(",");
}

/**
 * Resolve the effective exposure for a server: the explicitly requested modes,
 * or the server default (template `discoveryConfig` → discovery + pins, else
 * flat). Pins apply whenever discovery is among the modes — including when the
 * client requested discovery explicitly on a template that declares pins.
 */
export async function resolveExposureSettings(
  serverId: string,
  requested: ExposureMode[] | null,
): Promise<ExposureSettings> {
  const [row] = await db
    .select({ templateId: mcpServer.templateId })
    .from(mcpServer)
    .where(eq(mcpServer.id, serverId))
    .limit(1);
  const template = row?.templateId ? getMcpTemplate(row.templateId) : undefined;
  // `enabled` only controls the no-param DEFAULT; pins apply whenever
  // discovery is active, so a template can declare pins for clients that
  // request `?tools=discovery` explicitly (e.g. knowledge pins
  // search_knowledge) without defaulting to discovery itself.
  const discoveryConfig = template?.discoveryConfig;
  const modes =
    requested ?? (discoveryConfig?.enabled ? ["discovery" as const] : ["flat" as const]);
  const pinned = modes.includes("discovery") ? (discoveryConfig?.pinned ?? []) : [];
  return { modes, pinned };
}

// ---------------------------------------------------------------------------
// Member-tool capture
// ---------------------------------------------------------------------------

type RegisterTool = McpServer["registerTool"];
export type ToolHandle = ReturnType<RegisterTool>;
export type ToolHandler = (args: Record<string, unknown>, extra: unknown) => unknown;

export type CapturedMembers = {
  /** Wire handles (real when `onWire`, no-ops otherwise) for enable/disable. */
  handles: Map<string, ToolHandle>;
  /** Raw member callbacks, invoked from the code-mode sandbox. */
  handlers: Map<string, ToolHandler>;
};

const NOOP_HANDLE: ToolHandle = {
  enable() {},
  disable() {},
  remove() {},
  update() {},
} as unknown as ToolHandle;

/**
 * Register member tools in one pass, capturing both their wire handles and
 * their raw handlers. The SDK's `registerTool` is overloaded, so (like
 * `instrument.ts`) we erase its type at the patch site and trust the runtime
 * contract: every overload ends `…, cb)` and returns a handle.
 *
 * With `onWire: true` the call goes through the (already-instrumented)
 * `registerTool`, so the tools land in `tools/list` and their wire callbacks
 * stay traced. With `onWire: false` (code-only exposure) nothing reaches the
 * wire — only the handlers are held, to be invoked from inside the sandbox.
 */
export function captureMemberTools(
  server: McpServer,
  memberTools: ToolDefinition[],
  opts: { onWire: boolean },
): CapturedMembers {
  type Variadic = (...args: unknown[]) => unknown;
  const handles = new Map<string, ToolHandle>();
  const handlers = new Map<string, ToolHandler>();
  const original = (server.registerTool as unknown as Variadic).bind(server);
  const capturing: Variadic = (...args: unknown[]) => {
    const name = args[0] as string;
    handlers.set(name, args[args.length - 1] as ToolHandler);
    const handle = opts.onWire ? (original(...args) as ToolHandle) : NOOP_HANDLE;
    handles.set(name, handle);
    return handle;
  };
  (server as unknown as { registerTool: Variadic }).registerTool = capturing;
  for (const tool of memberTools) tool.register(server);
  (server as unknown as { registerTool: Variadic }).registerTool = original;
  return { handles, handlers };
}
