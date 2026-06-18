import type { ApiKeySurface } from "@/lib/auth/surfaces";

/**
 * The primary surface a grant served on — the prefix of the YTA column on the
 * /costs "Cost by access" table. MCP/REST/Chat are acronyms, not translated
 * UI copy. Shared by the table and the CSV export so they stay in lock-step.
 */
export function surfaceLabel(surfaces: readonly ApiKeySurface[]): string | null {
  if (surfaces.includes("mcp")) return "MCP";
  if (surfaces.includes("rest")) return "REST";
  if (surfaces.includes("chat")) return "Chat";
  return null;
}
