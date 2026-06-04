/**
 * Collapse the raw per-table `pg_total_relation_size` breakdown into a handful
 * of plain-language categories for the operator `/usage` page — non-technical
 * operators shouldn't have to know that `ce_*` / `embedding_cache` are vectors
 * or that `crawl_run_page` is crawl bookkeeping. The raw `tableSizes` stay on
 * the machine-readable endpoint for a billing control plane that wants detail.
 */
import type { TableSize } from "./db-size";

export type StorageCategory = "vectors" | "content" | "files" | "crawl" | "system";
export type CategorySize = { category: StorageCategory; bytes: number };

// The two vector tiers — Tier-1 `embedding_cache` + the runtime `ce_*` Tier-2
// tables — are the dominant consumer, so they get their own bucket.
const CONTENT = new Set(["chunk", "source_document", "source_document_relation"]);
const FILES = new Set(["uploaded_file", "file_asset", "staged_file"]);
const CRAWL = new Set([
  "crawl_run",
  "crawl_run_page",
  "crawl_source",
  "sitemap_url",
  "data_source",
]);

function categoryOf(table: string): StorageCategory {
  if (table.startsWith("ce_") || table === "embedding_cache") return "vectors";
  if (CONTENT.has(table)) return "content";
  if (FILES.has(table)) return "files";
  if (CRAWL.has(table)) return "crawl";
  // Everything else — model/provider registry, audit log, usage + metric
  // snapshots, eval history, users, API keys, MCP config — is operational.
  return "system";
}

const ORDER: StorageCategory[] = ["vectors", "content", "files", "crawl", "system"];

/** Aggregate raw table sizes into the five categories, largest-first. */
export function categorizeTables(tables: TableSize[]): CategorySize[] {
  const sums = new Map<StorageCategory, number>(ORDER.map((c) => [c, 0]));
  for (const t of tables) {
    const c = categoryOf(t.table);
    sums.set(c, (sums.get(c) ?? 0) + t.bytes);
  }
  return ORDER.map((category) => ({ category, bytes: sums.get(category) ?? 0 })).sort(
    (a, b) => b.bytes - a.bytes,
  );
}
