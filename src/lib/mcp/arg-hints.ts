/**
 * Extra guidance appended to a tool's argument-validation error. zod reports the
 * *missing/invalid* fields, but silently strips keys it doesn't know — so an
 * agent that invents a field name (`config` for `spec`, `id` for a slug-keyed op)
 * only ever sees "X is required"
 * and never learns the key it actually passed was wrong. This surfaces the
 * unrecognized keys (with the expected set) plus the two recurring shape mistakes.
 *
 * Shared by the direct MCP path (`tools/management/build.ts`) and the code-mode
 * path (`code-mode.ts`), since both validate args against the tool schema.
 */
export function unexpectedArgKeys(fieldKeys: Iterable<string>, raw: unknown): string[] {
  const known = new Set(fieldKeys);
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return Object.keys(obj).filter((k) => !known.has(k));
}

export function argProblemHint(fieldKeys: Iterable<string>, raw: unknown): string | null {
  const keys = [...fieldKeys];
  const known = new Set(keys);
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const parts: string[] = [];

  const unexpected = unexpectedArgKeys(keys, raw);
  if (unexpected.length > 0) {
    parts.push(
      `unexpected argument(s) ${unexpected.map((k) => `\`${k}\``).join(", ")} — not a parameter of this tool (expected: ${keys.map((k) => `\`${k}\``).join(", ") || "none"})`,
    );
  }
  if (known.has("slug") && obj.slug === undefined && typeof obj.id === "string") {
    parts.push(
      "this tool is keyed by `slug` (as returned by list_mcp_servers / list_collections), not the UUID `id`",
    );
  }
  if (known.has("spec") && obj.spec === undefined) {
    parts.push("pass the spec under a `spec` key: { spec: <the spec object>, prune?, confirm? }");
  }
  return parts.length > 0 ? parts.join("; ") : null;
}
