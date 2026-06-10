import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { probeSitemapStatus } from "@oddly-even/kravla";
import { crawlerRuntime } from "@/lib/crawler-runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { denied } = await requireCanApi("read", "Source");
  if (denied) return denied;

  const { searchParams } = new URL(request.url);
  const url = searchParams.get("url")?.trim();
  if (!url) {
    return NextResponse.json({ error: "missing ?url parameter" }, { status: 400 });
  }

  const { status } = await probeSitemapStatus(url, crawlerRuntime());
  return NextResponse.json({ status });
}
