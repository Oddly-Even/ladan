/**
 * Mark an embedding model as the deployment-wide default. The previous
 * default (if any) is cleared in the same transaction. Pre-fills the
 * embedding-model select in the operator's collection-create dialog and
 * file-workbench template parameter form.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireCanApi } from "@/lib/auth/authz";
import { withAudit } from "@/lib/audit/audited";
import { setEmbeddingModelDefault } from "@/lib/providers/embedding-models";

export const dynamic = "force-dynamic";

const IdSchema = z.uuid();

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied } = await requireCanApi("manage", "Provider");
  if (denied) return denied;

  const { id } = await params;
  const parsed = IdSchema.safeParse(id);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid id (must be uuid)" }, { status: 400 });
  }

  const updated = await withAudit(
    {
      action: "admin.model.set_default",
      targetType: "embedding_model",
      targetId: parsed.data,
      params: { id: parsed.data },
    },
    async () => setEmbeddingModelDefault(parsed.data),
  );

  if (!updated) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  return NextResponse.json(updated, { status: 200 });
}
