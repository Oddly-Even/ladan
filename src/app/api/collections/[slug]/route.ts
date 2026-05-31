import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { deleteCollectionBySlug } from "@/lib/providers/collections";

export const dynamic = "force-dynamic";

export async function DELETE(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { denied } = await requireCanApi("update", "Collection");
  if (denied) return denied;

  const { slug } = await params;
  const id = await deleteCollectionBySlug(slug);
  if (!id) return NextResponse.json({ error: "not found" }, { status: 404 });
  return new Response(null, { status: 204 });
}
