import { NextResponse } from "next/server";
import { resolveProvisioningBearer } from "@/lib/auth/provisioning";
import { getExternalKnowledgeMcpBlock } from "@/lib/providers/external-knowledge";

export const dynamic = "force-dynamic";

/**
 * `GET /api/collections/{slug}/mcp` — the external-knowledge-provider fallback
 * for recovering a collection's MCP block when the `POST /api/collections`
 * response wasn't captured inline. Provisioning-bearer only. The per-collection
 * token is **rotated** on read (cleartext is never stored), so any previously
 * issued token for this collection stops working — call this only as a recovery
 * step. See `getExternalKnowledgeMcpBlock`.
 */
export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const auth = await resolveProvisioningBearer(request);
  if (auth.denied) return auth.denied;

  const { slug } = await params;
  const block = await getExternalKnowledgeMcpBlock(slug);
  if (!block) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json(block, { status: 200 });
}
