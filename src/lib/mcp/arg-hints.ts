/**
 * Extra guidance appended to a tool's argument-validation error. zod reports the
 * *missing/invalid* fields, but silently strips keys it doesn't know — so an
 * agent that invents a field name (`config` for `spec`, `id` for a slug-keyed op,
 * `name` + `collectionSlugs` for a unified server) only ever sees "X is required"
 * and never learns the key it actually passed was wrong. This surfaces the
 * unrecognized keys (with the expected set) plus the two recurring shape mistakes.
 *
 * Shared by the direct MCP path (`tools/management/build.ts`) and the code-mode
 * gateway path (`code-mode.ts`), since both validate args against the tool schema.
 */
export function argProblemHint(fieldKeys: Iterable<string>, raw: unknown): string | null {
  const keys = [...fieldKeys];
  const known = new Set(keys);
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const parts: string[] = [];

  const unexpected = Object.keys(obj).filter((k) => !known.has(k));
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
