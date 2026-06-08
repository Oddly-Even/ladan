/**
 * Assemble the code-mode API documentation the model reads before writing code:
 * a `declare namespace codemode { ... }` block whose structure mirrors each
 * tool's optional namespace prefix (`wiki__search_knowledge` → `codemode.wiki.
 * search_knowledge`). `renderToolSignature` renders a single tool for
 * `search_docs` hits; `renderCodemodeApi` renders the whole surface.
 */
import type { z } from "zod";
import { argsTypeFromShape, tsTypeFromSchema } from "./zod-to-ts";

export type ToolDocInput = {
  name: string;
  description?: string;
  inputSchema: Record<string, z.ZodTypeAny>;
  /**
   * Optional result schema (a full Zod type — object, array, union, …). Rendered
   * as the `Promise<…>` return; `unknown` when absent.
   */
  outputSchema?: z.ZodTypeAny;
};

const INDENT = "  ";

// Member tools may be namespaced as `<member>__<tool>`. Split on the first
// `__`; tools without a prefix fall back to the flat `codemode.<tool>` form.
export function splitName(name: string): { namespace: string | null; fn: string } {
  const i = name.indexOf("__");
  if (i === -1) return { namespace: null, fn: name };
  return { namespace: name.slice(0, i), fn: name.slice(i + 2) };
}

function jsdoc(description: string | undefined, indent: string): string[] {
  if (!description) return [];
  const clean = description.replace(/\*\//g, "*\\/").trim();
  const lines = clean.split("\n").map((l) => l.trimEnd());
  if (lines.length === 1) return [`${indent}/** ${lines[0]} */`];
  return [`${indent}/**`, ...lines.map((l) => `${indent} * ${l}`), `${indent} */`];
}

function signature(fn: string, tool: ToolDocInput, depth: number): string {
  const argsType = argsTypeFromShape(tool.inputSchema, depth);
  const params = argsType ? `args: ${argsType}` : "";
  const returnType = tool.outputSchema ? tsTypeFromSchema(tool.outputSchema, depth) : "unknown";
  return `function ${fn}(${params}): Promise<${returnType}>;`;
}

/** Render one tool as a TS declaration (used for `search_docs` result entries). */
export function renderToolSignature(tool: ToolDocInput): string {
  const { namespace, fn } = splitName(tool.name);
  const indent = namespace ? INDENT.repeat(2) : INDENT;
  const body = [
    ...jsdoc(tool.description, indent),
    `${indent}${signature(fn, tool, namespace ? 2 : 1)}`,
  ];
  if (!namespace) return `declare namespace codemode {\n${body.join("\n")}\n}`;
  return `declare namespace codemode {\n${INDENT}namespace ${namespace} {\n${body.join("\n")}\n${INDENT}}\n}`;
}

/**
 * Compact one-line-per-tool inventory (`codemode.member.tool — description`) —
 * the whole catalog without full signatures, so a model can see everything that
 * exists even when the full API is too large to render. Used by `search_docs`
 * with no query on a large server.
 */
export function renderCatalogSummary(tools: ToolDocInput[]): string {
  return tools
    .map((tool) => {
      const { namespace, fn } = splitName(tool.name);
      const path = namespace ? `codemode.${namespace}.${fn}` : `codemode.${fn}`;
      const desc = (tool.description ?? "").split("\n")[0]?.trim() ?? "";
      const short = desc.length > 120 ? `${desc.slice(0, 117)}…` : desc;
      return short ? `- ${path} — ${short}` : `- ${path}`;
    })
    .join("\n");
}

/**
 * Names-only index of the whole `codemode.*` surface, grouped by member
 * namespace — one line per member (`codemode.<member>: toolA, toolB`) plus a
 * line for any un-namespaced tools. No signatures or descriptions, so it stays
 * compact enough to advertise in the server's `instructions` (always-in-context
 * at `initialize`), letting a client see what exists and where to start before
 * it calls `search_docs` for a signature.
 */
export function renderSymbolIndex(tools: ToolDocInput[]): string {
  const byNamespace = new Map<string, string[]>();
  const flat: string[] = [];
  for (const tool of tools) {
    const { namespace, fn } = splitName(tool.name);
    if (namespace === null) {
      flat.push(fn);
      continue;
    }
    const bucket = byNamespace.get(namespace) ?? [];
    bucket.push(fn);
    byNamespace.set(namespace, bucket);
  }
  const lines: string[] = [];
  for (const fn of flat) lines.push(`- codemode.${fn}`);
  for (const [namespace, fns] of byNamespace) {
    lines.push(`- codemode.${namespace}: ${fns.join(", ")}`);
  }
  return lines.join("\n");
}

/** Render the full `declare namespace codemode { ... }` API for a tool set. */
export function renderCodemodeApi(tools: ToolDocInput[]): string {
  const byNamespace = new Map<string | null, ToolDocInput[]>();
  for (const tool of tools) {
    const { namespace } = splitName(tool.name);
    const bucket = byNamespace.get(namespace) ?? [];
    bucket.push(tool);
    byNamespace.set(namespace, bucket);
  }

  const blocks: string[] = [];
  // Flat (un-prefixed) tools first, then each namespace.
  const flat = byNamespace.get(null);
  if (flat) {
    for (const tool of flat) {
      blocks.push(
        ...jsdoc(tool.description, INDENT),
        `${INDENT}${signature(splitName(tool.name).fn, tool, 1)}`,
      );
    }
  }
  for (const [namespace, bucket] of byNamespace) {
    if (namespace === null) continue;
    const inner: string[] = [];
    for (const tool of bucket) {
      inner.push(
        ...jsdoc(tool.description, INDENT.repeat(2)),
        `${INDENT.repeat(2)}${signature(splitName(tool.name).fn, tool, 2)}`,
      );
    }
    blocks.push(`${INDENT}namespace ${namespace} {`, ...inner, `${INDENT}}`);
  }

  return `declare namespace codemode {\n${blocks.join("\n")}\n}`;
}
