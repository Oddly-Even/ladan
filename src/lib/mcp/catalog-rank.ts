/**
 * BM25 ranking over a tool catalog. Shared by the discovery surface
 * (`search_tools`) and code mode (`search_docs`) so both rank the hidden tool
 * catalog the same way. BM25 (not embeddings) for robustness with short
 * technical tool names — matches the Tool Search Tool's BM25 variant.
 */
import type { ToolDefinition } from "./types";

export type CatalogEntry = {
  name: string;
  description: string;
  /** Grouping label for the no-match fallback digest (see `catalogFallbackText`). */
  group?: string;
  tokens: string[];
};

export const DEFAULT_MAX_RESULTS = 5;

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

export function buildCatalog(tools: ToolDefinition[]): CatalogEntry[] {
  return tools.map((t) => {
    const argNames = Object.keys(t.inputSchema ?? {});
    const description = t.description || t.title || t.name;
    return {
      name: t.name,
      description,
      ...(t.group ? { group: t.group } : {}),
      tokens: tokenize(`${t.name} ${t.title ?? ""} ${description} ${argNames.join(" ")}`),
    };
  });
}

/** Catalogs at or below this size are listed in full by the no-match fallback. */
export const FULL_LIST_THRESHOLD = 15;

/** Example tool names shown per group in the digest form of the fallback. */
const DIGEST_EXAMPLES_PER_GROUP = 5;

function firstSentence(text: string): string {
  const period = text.indexOf(". ");
  return period === -1 ? text : text.slice(0, period + 1);
}

/**
 * A browsable rendering of the whole catalog, for `search_tools` responses
 * that would otherwise dead-end (empty query, no BM25 match). Small catalogs
 * list every tool with the first sentence of its description; large ones
 * (the management server's ~170 ops) digest per `group` so the model can
 * re-search with a narrower term instead of concluding the server is empty.
 */
export function catalogFallbackText(catalog: CatalogEntry[]): string {
  if (catalog.length === 0) return "This server has no tools.";
  if (catalog.length <= FULL_LIST_THRESHOLD) {
    return catalog.map((e) => `- ${e.name}: ${firstSentence(e.description)}`).join("\n");
  }
  const groups = new Map<string, string[]>();
  for (const entry of catalog) {
    const key = entry.group ?? "other";
    const names = groups.get(key) ?? [];
    names.push(entry.name);
    groups.set(key, names);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([group, names]) => {
      const shown = names.slice(0, DIGEST_EXAMPLES_PER_GROUP).join(", ");
      const rest = names.length - DIGEST_EXAMPLES_PER_GROUP;
      return `- ${group} (${names.length} tool${names.length === 1 ? "" : "s"}): ${shown}${rest > 0 ? ", …" : ""}`;
    })
    .join("\n");
}

/**
 * Classic BM25 (k1=1.5, b=0.75). Returns the top-N entries with score > 0.
 */
export function bm25(
  query: string,
  catalog: CatalogEntry[],
  maxResults = DEFAULT_MAX_RESULTS,
): CatalogEntry[] {
  const qTerms = tokenize(query);
  if (qTerms.length === 0 || catalog.length === 0) return [];
  const k1 = 1.5;
  const b = 0.75;
  const n = catalog.length;
  const avgdl = catalog.reduce((sum, e) => sum + e.tokens.length, 0) / n;

  const df = new Map<string, number>();
  for (const entry of catalog) {
    for (const term of new Set(entry.tokens)) df.set(term, (df.get(term) ?? 0) + 1);
  }

  const scored = catalog.map((entry) => {
    const tf = new Map<string, number>();
    for (const term of entry.tokens) tf.set(term, (tf.get(term) ?? 0) + 1);
    let score = 0;
    for (const term of qTerms) {
      const f = tf.get(term) ?? 0;
      if (f === 0) continue;
      const docFreq = df.get(term) ?? 0;
      const idf = Math.log(1 + (n - docFreq + 0.5) / (docFreq + 0.5));
      const denom = f + k1 * (1 - b + (b * entry.tokens.length) / avgdl);
      score += idf * ((f * (k1 + 1)) / denom);
    }
    return { entry, score };
  });

  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxResults)
    .map((s) => s.entry);
}
