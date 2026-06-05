import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { listEmbeddingModels } from "@/lib/providers/embedding-models";

export const dynamic = "force-dynamic";

export async function GET(_request: Request) {
  const { denied } = await requireCanApi("manage", "Provider");
  if (denied) return denied;

  const items = await listEmbeddingModels();
  return NextResponse.json({ items });
}
