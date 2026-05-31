import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { scopeCheckForUrl } from "@/lib/sources/scope-check";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { denied } = await requireCanApi("read", "Source");
  if (denied) return denied;

  const { searchParams } = new URL(request.url);
  const url = searchParams.get("url")?.trim();
  if (!url) {
    return NextResponse.json({ error: "missing ?url parameter" }, { status: 400 });
  }

  const collectionSlug = searchParams.get("collectionSlug") ?? undefined;
  const result = await scopeCheckForUrl({ url, collectionSlug });

  return NextResponse.json(result);
}
