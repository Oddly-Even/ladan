import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { sitemapExists } from "@/lib/crawler/sitemap";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { denied } = await requireCanApi("read", "Source");
  if (denied) return denied;

  const { searchParams } = new URL(request.url);
  const url = searchParams.get("url")?.trim();
  if (!url) {
    return NextResponse.json({ error: "missing ?url parameter" }, { status: 400 });
  }

  const found = await sitemapExists(url);
  return NextResponse.json({ found });
}
