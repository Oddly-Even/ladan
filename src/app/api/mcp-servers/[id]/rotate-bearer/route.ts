/**
 * Rotate the bearer for an existing MCP server. Eneo's recovery path
 * when its stored bearer is lost — the new plaintext is returned exactly
 * once; the old bearer is rejected immediately on `/mcp/{slug}`.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth/admin-guard";
import { withAudit } from "@/lib/audit/audited";
import { rotateMcpServerBearer } from "@/lib/mcp/mcp-servers";

export const dynamic = "force-dynamic";

const IdSchema = z.uuid();

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = requireAdmin(request);
  if (denied) return denied;

  const { id } = await params;
  const parsed = IdSchema.safeParse(id);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid id (must be uuid)" }, { status: 400 });
  }

  const rotated = await withAudit(
    {
      action: "admin.mcp_server.rotate_bearer",
      targetType: "mcp_server",
      targetId: parsed.data,
      params: { id: parsed.data },
    },
    async () => rotateMcpServerBearer(parsed.data),
  );

  if (!rotated) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  return NextResponse.json(rotated, { status: 200 });
}
