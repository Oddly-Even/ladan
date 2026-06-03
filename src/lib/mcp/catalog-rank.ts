/**
 * BM25 ranking over a tool catalog. Shared by the unified-server discovery
 * surface (`search_tools`) and code mode (`search_docs`) so both rank the hidden
 * member catalog the same way. BM25 (not embeddings) for robustness with short
 * technical tool names — matches the Tool Search Tool's BM25 variant.
 */
import type { ToolDefinition } from "./types";

export type CatalogEntry = {
  name: string;
  description: string;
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
      tokens: tokenize(`${t.name} ${t.title ?? ""} ${description} ${argNames.join(" ")}`),
    };
  });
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
