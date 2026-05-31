import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { EmbeddingModelCreateSchema } from "@/lib/schemas/embedding-model";
import { createEmbeddingModel, listEmbeddingModels } from "@/lib/providers/embedding-models";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const { denied } = await requireCanApi("manage", "Provider");
  if (denied) return denied;

  const parsed = EmbeddingModelCreateSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "validation", issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const row = await createEmbeddingModel(parsed.data);
    return NextResponse.json(row, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("not found")) {
      return NextResponse.json({ error: message }, { status: 404 });
    }
    throw err;
  }
}

export async function GET(_request: Request) {
  const { denied } = await requireCanApi("manage", "Provider");
  if (denied) return denied;

  const items = await listEmbeddingModels();
  return NextResponse.json({ items });
}
