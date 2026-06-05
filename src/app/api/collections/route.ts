import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { listCollections } from "@/lib/providers/collections";

export const dynamic = "force-dynamic";

export async function GET(_request: Request) {
  const { denied } = await requireCanApi("read", "Collection");
  if (denied) return denied;

  const items = await listCollections();
  return NextResponse.json({ items });
}
