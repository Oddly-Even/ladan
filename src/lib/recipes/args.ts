/**
 * `{{var}}` template handling shared by both recipe projectors. The placeholders
 * in a recipe body are the recipe's parameters: the MCP projection turns each into
 * a structured prompt argument and substitutes it server-side; OpenWebUI leaves
 * the literal `{{var}}` for its own prompt-variable UI to fill.
 */

// Unicode-aware so Swedish var names work (`{{ämne}}`, `{{fråga}}`). Whitespace
// inside the braces is tolerated.
const VAR_RE = /\{\{\s*([\p{L}\p{N}_]+)\s*\}\}/gu;

/** Distinct `{{var}}` names in `body`, in first-seen order. */
export function argsFromBody(body: string): string[] {
  const seen = new Set<string>();
  for (const m of body.matchAll(VAR_RE)) {
    if (m[1]) seen.add(m[1]);
  }
  return [...seen];
}

/**
 * Substitute `{{var}}` with the supplied value. A variable with no value is left
 * as its literal `{{var}}` token (so a partially-filled invocation degrades to a
 * still-usable instruction rather than an empty hole).
 */
export function substituteVars(body: string, args: Record<string, string | undefined>): string {
  return body.replace(VAR_RE, (_full, name: string) => args[name] ?? `{{${name}}}`);
}
