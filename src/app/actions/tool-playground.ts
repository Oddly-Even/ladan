"use server";

/**
 * Operator-facing tool playground actions. Session-gated (no bearer); the
 * playground exists so operators can verify retrieval end-to-end from the
 * UI without spinning up MCP Inspector or wiring a real chat client.
 *
 * The actual dispatch logic lives in `src/lib/mcp/tools/run-tool-on-server.ts`
 * so it can be unit-tested without standing up a session cookie. This file
 * is the trust boundary: it asserts session, parses inputs, and delegates.
 *
 * A `runQueryOnCollectionAction(collectionSlug, params)` companion will
 * land here in a follow-up slice — same module, same auth, synthesizes a
 * `search_knowledge` invocation against `{ collectionIds: [resolvedId] }`.
 */
import { requireSession } from "@/lib/auth/session";
import { runToolOnServer } from "@/lib/mcp/tools/run-tool-on-server";
import type { ToolRunResult } from "@/lib/mcp/tools/run-tool";

export async function runToolOnServerAction(
  serverSlug: string,
  toolName: string,
  params: Record<string, unknown>,
): Promise<ToolRunResult> {
  await requireSession();
  return runToolOnServer(serverSlug, toolName, params);
}
