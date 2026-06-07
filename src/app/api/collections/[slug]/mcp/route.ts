import { NextResponse } from "next/server";
import { resolveProvisioningBearer } from "@/lib/auth/provisioning";
import {
  getExternalKnowledgeMcpBlock,
  regroupProvisionedCollectionGrant,
} from "@/lib/providers/external-knowledge";
import { ExternalKnowledgeCollectionRegroupSchema } from "@/lib/schemas/collection";
import { recordAudit } from "@/lib/audit/recorder";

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

/**
 * `PATCH /api/collections/{slug}/mcp` — re-group / re-tag the per-collection
 * grant of an already-provisioned collection, without re-minting its token.
 * Provisioning-bearer only (the bearer can otherwise only set grouping at
 * create time). Body: `{ group?: string | null, tags?: string[] }`.
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const auth = await resolveProvisioningBearer(request);
  if (auth.denied) return auth.denied;

  const parsed = ExternalKnowledgeCollectionRegroupSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "validation", issues: parsed.error.issues }, { status: 400 });
  }

  const { slug } = await params;
  const startedAt = Date.now();
  const result = await regroupProvisionedCollectionGrant(slug, parsed.data);
  if (!result) return NextResponse.json({ error: "not found" }, { status: 404 });
  await recordAudit({
    action: "collection.regroup",
    actorKind: "api-key",
    actorRef: auth.apiKeyId,
    targetType: "collection",
    targetId: result.id,
    params: { slug: result.slug, ...parsed.data },
    result: "ok",
    latencyMs: Date.now() - startedAt,
  });
  return NextResponse.json({ ok: true }, { status: 200 });
}
