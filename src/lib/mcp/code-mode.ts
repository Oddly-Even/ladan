/**
 * Code-mode tool exposure — the third mode beside
 * `flat` and `discovery`. Instead of advertising member tools individually, the
 * server exposes exactly two meta-tools:
 *
 *   - `search_docs` — BM25 over the member catalog (shared with discovery's
 *     `search_tools`), returning TypeScript signatures the model reads before
 *     writing code.
 *   - `run_code` — runs model-written JS in the QuickJS sandbox, with member
 *     tools bridged in as `codemode.<member>.<tool>(args)`.
 *
 * Member tool handlers are captured by intercepting `registerTool`
 * (`captureMemberTools` in `exposure.ts`). In code-only exposure the member
 * tools are NOT registered on the wire — only their handlers are held, to be
 * invoked from inside the sandbox. In a combined exposure (`flat,code` /
 * `discovery,code`) the members are also on the wire and the same handler map
 * backs the sandbox.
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
import type { ToolHandler } from "./exposure";
import { argProblemHint, unexpectedArgKeys } from "./arg-hints";
import { type CatalogEntry, bm25, buildCatalog } from "./catalog-rank";
import {
  renderCatalogSummary,
  renderCodemodeApi,
  renderSymbolIndex,
  splitName,
  type ToolDocInput,
} from "@/lib/codemode/catalog-docs";
import {
  runInQuickJs,
  type ResolvedProvider,
  type SandboxLimits,
  type ToolFn,
} from "@/lib/codemode/quickjs-executor";
import { planStubMessage } from "./plan-stub";
import { codeModeLimits } from "@/lib/sandbox/limits";
import { loadConfig } from "@/lib/config";

/** Resolve the sandbox limits from deployment config (the `CODEMODE_*` knobs). */
export function codeModeLimitsFromConfig(): Partial<SandboxLimits> {
  return codeModeLimits();
}

/** Above this many characters, `search_docs` with no query nudges instead of dumping the whole API. */
const FULL_API_CHAR_BUDGET = 4000;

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
  // Prefer structuredContent — the text block is human-facing rendering
  // (management ops emit markdown there), not data. `management_op` wraps the
  // actual result as `{ result: … }` to satisfy the object-only structured
  // shape; unwrap it so guest code gets the value directly.
  const sc = result.structuredContent;
  if (sc !== undefined) {
    if (typeof sc === "object" && sc !== null && !Array.isArray(sc)) {
      const keys = Object.keys(sc as Record<string, unknown>);
      if (keys.length === 1 && keys[0] === "result") {
        return (sc as Record<string, unknown>).result;
      }
    }
    return sc;
  }
  // No structured channel: JSON object/array text parses to the value
  // (datasets/browse/get tools serialize JSON into text), else raw text.
  const text = joinText(result);
  const trimmed = text.trimStart();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.parse(text);
    } catch {
      // not valid JSON — fall through to text
    }
  }
  return text || null;
}

function textResult(text: string, isError = false) {
  return { content: [{ type: "text" as const, text }], isError };
}

function logsBlock(logs: string[] | undefined): string {
  return logs && logs.length > 0 ? `\n\nLogs:\n${logs.join("\n")}` : "";
}

/**
 * Re-apply a member tool's own input schema before invoking its captured
 * handler. Code mode calls the handler directly, bypassing the SDK's
 * registerTool validation, so without this the bounds, defaults, and coercions
 * a tool declares (e.g. `ingest_urls`' 1..20 URL array) would not hold.
 */
function parseToolArgs(name: string, schema: z.ZodType, args: unknown): Record<string, unknown> {
  // Reject keys the tool doesn't declare BEFORE parsing. zod strip mode drops
  // them silently, so a guessed pagination field (`cursor` instead of `offset`)
  // would otherwise validate fine and return page 1 again with no feedback.
  const fieldKeys = schema instanceof z.ZodObject ? Object.keys(schema.shape) : [];
  if (unexpectedArgKeys(fieldKeys, args).length > 0) {
    throw new Error(`invalid arguments for ${name}: ${argProblemHint(fieldKeys, args)}`);
  }
  try {
    return schema.parse(args ?? {}) as Record<string, unknown>;
  } catch (err) {
    if (err instanceof z.ZodError) {
      const detail = err.issues
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ");
      const keys = schema instanceof z.ZodObject ? Object.keys(schema.shape) : [];
      const hint = argProblemHint(keys, args);
      throw new Error(`invalid arguments for ${name}: ${detail}${hint ? ` — ${hint}` : ""}`);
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
  planMode: boolean,
): ResolvedProvider[] {
  const byNamespace = new Map<string, Record<string, ToolFn>>();
  for (const tool of memberTools) {
    const handler = handlers.get(tool.name);
    if (!handler) continue;
    const schema = z.object(tool.inputSchema);
    // Plan mode: the member's typed return value can't be faked, so a mutating
    // call throws (guest-catchable) instead of returning a deferral object —
    // but only after arg validation, so a bad shape still surfaces as the real
    // validation error during planning.
    const planStubbed = planMode && tool.annotations?.readOnlyHint !== true;
    const { namespace, fn } = splitName(tool.name);
    const nsKey = namespace ?? "";
    const bucket = byNamespace.get(nsKey) ?? {};
    bucket[fn] = async (args: unknown, signal?: AbortSignal) => {
      const parsed = parseToolArgs(tool.name, schema, args);
      if (planStubbed) throw new Error(planStubMessage(tool.name));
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
  /**
   * Plan-mode sandbox (the playground chat's planning pass): mutating members
   * stay visible in `search_docs` / the symbol index, but calling one inside
   * `run_code` throws `planStubMessage` after validating the arguments.
   */
  planMode?: boolean;
};

/**
 * Server `instructions` for a code-mode server: a names-only index of the whole
 * `codemode.*` surface plus how to use it. The MCP `initialize` result carries
 * this, so a client folds it into the model's context up front — the model sees
 * every available tool name (where to start) before it calls `search_docs` for a
 * signature or writes `run_code`. English only, like every MCP-wire surface.
 *
 * `wireSurface` adapts the first paragraph to the exposure combo: `"none"`
 * (code-only — members exist only inside the sandbox), `"flat"` (members are
 * also individual wire tools), or `"discovery"` (members are also reachable
 * via the `search_tools`/`load_tools` handshake).
 */
export function codeModeInstructions(
  memberTools: ToolDefinition[],
  opts: { wireSurface?: "none" | "flat" | "discovery" } = {},
): string {
  const docs: ToolDocInput[] = memberTools.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
    outputSchema: t.outputSchema,
  }));
  const surface = opts.wireSurface ?? "none";
  const membersClause =
    surface === "flat"
      ? "The member tools are also exposed as individual wire tools, but for any multi-step task prefer ONE `run_code` program (`await codemode.<member>.<tool>(args)`) over many separate tool calls."
      : surface === "discovery"
        ? "The member tools are also reachable individually via the `search_tools`/`load_tools` handshake, but for any multi-step task prefer ONE `run_code` program (`await codemode.<member>.<tool>(args)`) over many separate tool calls."
        : "Don't expect the member tools as individual wire tools — call them from inside `run_code` as `await codemode.<member>.<tool>(args)`.";
  return [
    `This server runs in code mode. It exposes \`search_docs\` (look up a tool's TypeScript signature) and \`run_code\` (run ONE async JavaScript program that orchestrates the tools below via the \`codemode.*\` API). ${membersClause}`,
    ``,
    `Available tools (${docs.length}) — call \`search_docs\` with a keyword for a tool's full signature before using it:`,
    renderSymbolIndex(docs),
  ].join("\n");
}

/**
 * Register the `search_docs` + `run_code` meta-tools over an already-captured
 * member handler map (`captureMemberTools` in `exposure.ts`). Whether the
 * members are also on the wire is the caller's concern — the sandbox bridge
 * is the same either way.
 */
export function registerCodeModeMetaTools(
  server: McpServer,
  memberTools: ToolDefinition[],
  handlers: Map<string, ToolHandler>,
  opts: CodeModeOptions = {},
): void {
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
        "Discover this server's tools as a `codemode.*` TypeScript API, then write a SINGLE `run_code` program that calls them (each `codemode.*` function is async — await it). CALL THIS WITH NO ARGUMENTS FIRST to get the COMPLETE list of every available tool (an index of names, or full signatures on a small server) — start here so you know what exists. Pass a `query` to get full TypeScript signatures for the tools matching those keywords. The catalog is larger than any keyword search returns, so before telling the user a capability is missing or that you lack permission, list everything with no arguments — a tool you haven't looked up yet is not the same as a tool that doesn't exist.",
      inputSchema: {
        query: z
          .string()
          .max(200)
          .optional()
          .describe(
            "Keywords describing the capability you need, e.g. 'search knowledge'. OMIT this entirely to list every available tool — do that first to see the full catalog.",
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
        // No keyword match — don't dead-end. Return the full names-only index so
        // the model can see every tool that exists (the query was just off) and
        // pick one to look up, instead of concluding a capability is missing.
        return textResult(
          `No tool name/description matched "${trimmed}". This is the COMPLETE ${docs.length}-tool catalog — the capability you want is likely here under a different name. (Tip: call search_docs with NO arguments any time to get this full list.) Call search_docs again with one of these names (or a keyword from it) for its full signature:\n\n${renderSymbolIndex(docs)}`,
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
      const providers = buildProviders(memberTools, handlers, extra, opts.planMode === true);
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
