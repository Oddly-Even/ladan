import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { probeFeed } from "@/lib/crawler/feed/parse";

export const dynamic = "force-dynamic";

/**
 * Resolve a URL to its RSS/Atom feed for the add-source dialog. Returns the
 * feed (following `<link rel="alternate">` autodiscovery when the URL is a
 * page), or `{ found: false }` when nothing resolves.
 */
export async function GET(request: Request) {
  const { denied } = await requireCanApi("read", "Source");
  if (denied) return denied;

  const { searchParams } = new URL(request.url);
  const url = searchParams.get("url")?.trim();
  if (!url) {
    return NextResponse.json({ error: "missing ?url parameter" }, { status: 400 });
  }

  const result = await probeFeed(url);
  if (!result) return NextResponse.json({ found: false });
  return NextResponse.json({ found: true, ...result });
}
