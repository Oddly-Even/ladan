/**
 * MCP-server REST surface for admin callers (upstream integrations or CLI):
 *  - `GET` lists every MCP server in this deployment (no bearer plaintext)
 *
 * Operator UI uses server actions in `src/app/actions/mcp-servers.ts`
 * instead; both code paths funnel through `provisionMcpFromTemplate` so
 * validation + audit semantics stay consistent.
 */
import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { listMcpServers } from "@/lib/mcp/mcp-servers";

export const dynamic = "force-dynamic";

export async function GET(_request: Request) {
  const { denied } = await requireCanApi("manage", "McpServer");
  if (denied) return denied;

  const items = await listMcpServers();
  return NextResponse.json({ items });
}
