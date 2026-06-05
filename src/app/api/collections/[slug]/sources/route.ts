import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { listCrawlSourcesForCollection } from "@/lib/sources/crawl-sources";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { denied } = await requireCanApi("read", "Source");
  if (denied) return denied;

  const { slug } = await params;
  const items = await listCrawlSourcesForCollection(slug);
  return NextResponse.json({ items });
}
