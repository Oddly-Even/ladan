/**
 * Tool registry — Phase 1 returns a single hard-coded tool for every
 * Collection. Phase 2+ will resolve per-Collection tool lists from a
 * `collection_tool` table here, leaving the rest of the codebase unchanged.
 *
 * The `searchDeps` arg is for tests (injects a deterministic query embedder).
 */
import { buildSearchKnowledgeTool } from "./tools/search-knowledge";
import type { SearchDeps } from "./search-service";
import type { ToolDefinition } from "./types";

export function toolsForCollection(
  _collectionId: string,
  searchDeps: SearchDeps = {},
): ToolDefinition[] {
  // Hard-coded for Phase 1. Future signature stays the same; only the body
  // changes when `collection_tool` lands.
  return [buildSearchKnowledgeTool(searchDeps)];
}
