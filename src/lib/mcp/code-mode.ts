/**
 * Code-mode exposure for unified (gateway) servers — the third mode beside
 * `flat` and `discovery`. Instead of advertising member tools individually, the
 * server exposes exactly two meta-tools:
 *
 *   - `search_docs` — BM25 over the member catalog (shared with discovery's
 *     `search_tools`), returning TypeScript signatures the model reads before
 *     writing code.
 *   - `run_code` — runs model-written JS in the QuickJS sandbox, with member
 *     tools bridged in as `codemode.<member>.<tool>(args)`.
 *
 * Member tool handlers are captured by intercepting `registerTool` (the same
 * trick as `registerUnifiedServerWithDiscovery`) but, unlike discovery, the
 * member tools are NOT registered on the wire — only their handlers are held,
 * to be invoked from inside the sandbox.
 *
 * Auth is not re-implemented: calls run the member handlers, which already
 * carry the server's per-tool authorization. Audit/tracing is coarser, though —
 * the HTTP route records only the outer `run_code` tools/call, not each member
 * call made from inside the sandbox (see docs/codemode.md). Member input is
 * re-validated here against each tool's own input schema (see `buildProviders`),
 * since calling the captured handler bypasses the SDK's registerTool validation.
 * Interactive tools that rely on elicitation (`ask_user`) do not work in code
 * mode — it is non-interactive orchestration only.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AppLocale } from "@/i18n/routing";
import { defaultToolTitle } from "@/lib/mcp/i18n/tool-titles";
import type { ToolDefinition } from "./types";
import { type CatalogEntry, bm25, buildCatalog } from "./catalog-rank";
import {
  renderCatalogSummary,
  renderCodemodeApi,
  splitName,
  type ToolDocInput,
} from "@/lib/codemode/catalog-docs";
import {
  runInQuickJs,
  type ResolvedProvider,
  type SandboxLimits,
  type ToolFn,
} from "@/lib/codemode/quickjs-executor";
import { loadConfig } from "@/lib/config";

/** Resolve the sandbox limits from deployment config (the `CODEMODE_*` knobs). */
export function codeModeLimitsFromConfig(): Partial<SandboxLimits> {
  const c = loadConfig();
  return {
    timeoutMs: c.CODEMODE_TIMEOUT_MS,
    maxToolMs: c.CODEMODE_MAX_TOOL_MS,
    memoryLimitMb: c.CODEMODE_MEMORY_LIMIT_MB,
    maxToolCalls: c.CODEMODE_MAX_TOOL_CALLS,
    maxOutputBytes: c.CODEMODE_MAX_OUTPUT_BYTES,
    maxLogBytes: c.CODEMODE_MAX_LOG_BYTES,
  };
}

/** Above this many characters, `search_docs` with no query nudges instead of dumping the whole API. */
const FULL_API_CHAR_BUDGET = 4000;

type ToolHandler = (args: Record<string, unknown>, extra: unknown) => unknown;

type McpContentBlock = { type: string; text?: string };
type McpToolResult = {
  content?: McpContentBlock[];
  isError?: boolean;
  structuredContent?: unknown;
};

function joinText(result: McpToolResult): string {
  return (result.content ?? [])
    .filter((c) => c.type === "text" && typeof c.text === "string")
    .map((c) => c.text as string)
    .join("\n");
}

/**
 * Turn a member tool's `CallToolResult` into the value the sandbox guest sees:
 * structured content when present, else parsed-JSON-or-text. A tool error
 * becomes a thrown exception so guest code can `try/catch` it.
 */
function adaptForGuest(result: McpToolResult): unknown {
  if (result.isError) throw new Error(joinText(result) || "tool error");
  // Prefer JSON object/array text. `management_op` (and similar) serialize the
  // actual result into the text block un-enveloped, while `structuredContent`
  // wraps it (e.g. `{ result: … }` to satisfy the object-only structured shape);
  // parsing the text hands the guest the value directly.
  const text = joinText(result);
  const trimmed = text.trimStart();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.parse(text);
    } catch {
      // not valid JSON — fall through to structuredContent / text
    }
  }
  if (result.structuredContent !== undefined) return result.structuredContent;
  return text || null;
}

function textResult(text: string, isError = false) {
  return { content: [{ type: "text" as const, text }], isError };
}

function logsBlock(logs: string[] | undefined): string {
  return logs && logs.length > 0 ? `\n\nLogs:\n${logs.join("\n")}` : "";
}

const NOOP_HANDLE = {
  enable() {
    return NOOP_HANDLE;
  },
  disable() {
    return NOOP_HANDLE;
  },
  remove() {},
  update() {
    return NOOP_HANDLE;
  },
};

/** Capture member tool handlers without exposing the tools on the wire. */
function captureHandlers(
  server: McpServer,
  memberTools: ToolDefinition[],
): Map<string, ToolHandler> {
  const handlers = new Map<string, ToolHandler>();
  type Variadic = (...args: unknown[]) => unknown;
  const original = (server.registerTool as unknown as Variadic).bind(server);
  const capturing: Variadic = (...args: unknown[]) => {
    const name = args[0] as string;
    const handler = args[args.length - 1] as ToolHandler;
    handlers.set(name, handler);
    return NOOP_HANDLE;
  };
  (server as unknown as { registerTool: Variadic }).registerTool = capturing;
  for (const tool of memberTools) tool.register(server);
  (server as unknown as { registerTool: Variadic }).registerTool = original;
  return handlers;
}

/**
 * Re-apply a member tool's own input schema before invoking its captured
 * handler. Code mode calls the handler directly, bypassing the SDK's
 * registerTool validation, so without this the bounds, defaults, and coercions
 * a tool declares (e.g. `ingest_urls`' 1..20 URL array) would not hold.
 */
function parseToolArgs(name: string, schema: z.ZodType, args: unknown): Record<string, unknown> {
  try {
    return schema.parse(args ?? {}) as Record<string, unknown>;
  } catch (err) {
    if (err instanceof z.ZodError) {
      const detail = err.issues
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ");
      throw new Error(`invalid arguments for ${name}: ${detail}`);
    }
    throw err;
  }
}

/**
 * Merge the sandbox's per-call abort signal into the member handler's `extra`,
 * so tools that honor `extra.signal` (elicitation round-trips, long polls) are
 * cancelled when the per-tool timeout fires. Other `extra` fields pass through.
 */
function withSignal(extra: unknown, signal: AbortSignal): unknown {
  if (extra && typeof extra === "object") {
    const existing = (extra as { signal?: AbortSignal }).signal;
    const merged = existing ? AbortSignal.any([existing, signal]) : signal;
    return { ...(extra as Record<string, unknown>), signal: merged };
  }
  return { signal };
}

function buildProviders(
  memberTools: ToolDefinition[],
  handlers: Map<string, ToolHandler>,
  extra: unknown,
): ResolvedProvider[] {
  const byNamespace = new Map<string, Record<string, ToolFn>>();
  for (const tool of memberTools) {
    const handler = handlers.get(tool.name);
    if (!handler) continue;
    const schema = z.object(tool.inputSchema);
    const { namespace, fn } = splitName(tool.name);
    const nsKey = namespace ?? "";
    const bucket = byNamespace.get(nsKey) ?? {};
    bucket[fn] = async (args: unknown, signal?: AbortSignal) => {
      const parsed = parseToolArgs(tool.name, schema, args);
      const handlerExtra = signal ? withSignal(extra, signal) : extra;
      return adaptForGuest((await handler(parsed, handlerExtra)) as McpToolResult);
    };
    byNamespace.set(nsKey, bucket);
  }
  return [...byNamespace].map(([name, fns]) => ({ name, fns }));
}

export type CodeModeOptions = {
  sessionId?: string;
  limits?: Partial<SandboxLimits>;
  /** Deployment locale for the meta-tool titles; falls back to MCP_DEFAULT_LOCALE. */
  locale?: AppLocale;
};

export function registerUnifiedServerWithCodeMode(
  server: McpServer,
  memberTools: ToolDefinition[],
  opts: CodeModeOptions = {},
): void {
  const handlers = captureHandlers(server, memberTools);
  const catalog = buildCatalog(memberTools);
  const docs: ToolDocInput[] = memberTools.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
    outputSchema: t.outputSchema,
  }));

  const locale = opts.locale ?? loadConfig().MCP_DEFAULT_LOCALE;
  registerSearchDocs(server, catalog, docs, locale);
  registerRunCode(server, memberTools, handlers, opts, locale);
}

function registerSearchDocs(
  server: McpServer,
  catalog: CatalogEntry[],
  docs: ToolDocInput[],
  locale: AppLocale,
): void {
  const docByName = new Map(docs.map((d) => [d.name, d]));
  server.registerTool(
    "search_docs",
    {
      title: defaultToolTitle("search_docs", locale) ?? "Search the code-mode API",
      description:
        "Search this server's tools and get back their TypeScript signatures as a `codemode.*` API, then write a SINGLE `run_code` program that calls them (each `codemode.*` function is async — await it). Omit the query to list the ENTIRE catalog of available tools. The catalog is larger than any one search returns, so before telling the user a capability is missing or that you lack permission, search here (or browse the full catalog with an empty query) — a tool you haven't looked up yet is not the same as a tool that doesn't exist.",
      inputSchema: {
        query: z
          .string()
          .max(200)
          .optional()
          .describe(
            "Keywords describing the capability you need, e.g. 'search knowledge'. Omit to browse.",
          ),
      },
    },
    async ({ query }: { query?: string }) => {
      const trimmed = (query ?? "").trim();
      if (!trimmed) {
        const full = renderCodemodeApi(docs);
        if (full.length <= FULL_API_CHAR_BUDGET) {
          return textResult(
            `Code-mode API (${docs.length} tool(s)). Write JavaScript in run_code that calls these:\n\n${full}`,
          );
        }
        // Too large to render every signature — list the whole inventory (name +
        // description) so nothing looks missing, and point to keyword search for
        // each tool's full signature.
        return textResult(
          `This server exposes all ${docs.length} tools below via the codemode.* API. This is the COMPLETE list — if a capability you need is here, it's available (search_docs with a keyword for a tool's full TypeScript signature before calling it). Don't assume a capability is missing or that you lack permission without checking this list.\n\n${renderCatalogSummary(docs)}`,
        );
      }
      const hits = bm25(trimmed, catalog);
      if (hits.length === 0) {
        return textResult(
          `No tool matched "${trimmed}". This server has ${docs.length} tool(s) — try broader or different keywords.`,
        );
      }
      const hitDocs = hits
        .map((h) => docByName.get(h.name))
        .filter((d): d is ToolDocInput => d !== undefined);
      return textResult(
        `Found ${hits.length} tool(s) for "${trimmed}". Write a single run_code program that uses these codemode.* functions (await each), doing the whole task in one call:\n\n${renderCodemodeApi(hitDocs)}`,
      );
    },
  );
}

function registerRunCode(
  server: McpServer,
  memberTools: ToolDefinition[],
  handlers: Map<string, ToolHandler>,
  opts: CodeModeOptions,
  locale: AppLocale,
): void {
  server.registerTool(
    "run_code",
    {
      title: defaultToolTitle("run_code", locale) ?? "Run orchestration code",
      description:
        "Run ONE async JavaScript program that does the whole task by orchestrating this server's tools via the `codemode.*` API (call `search_docs` first for signatures). Each `codemode.<member>.<tool>(args)` is async — `await` it. Strongly prefer a single `run_code` call: chain several tool calls, loop, join, and filter inside the program, then `return` ONLY the data you need. This replaces many separate tool calls with one and keeps just the final result instead of every intermediate response in the conversation. No network, filesystem, or imports are available.",
      inputSchema: {
        code: z
          .string()
          .describe(
            "JavaScript body. `await codemode.<member>.<tool>(args)` for each call (they're async) and `return` the final value. Do as much as possible here rather than across multiple run_code calls. Example: `const c = await codemode.billing.findCustomer({ email }); const inv = await codemode.billing.listInvoices({ customerId: c.id }); return inv.filter(i => i.status === 'overdue').map(i => i.id);`",
          ),
      },
    },
    async ({ code }: { code: string }, extra: unknown) => {
      const providers = buildProviders(memberTools, handlers, extra);
      const res = await runInQuickJs({ code, providersOrFns: providers, ...opts.limits });
      if (res.error) {
        return textResult(`Error: ${res.error}${logsBlock(res.logs)}`, true);
      }
      const out =
        typeof res.result === "string" ? res.result : JSON.stringify(res.result ?? null, null, 2);
      return textResult(`${out}${logsBlock(res.logs)}`);
    },
  );
}
