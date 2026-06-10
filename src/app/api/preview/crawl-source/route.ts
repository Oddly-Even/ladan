import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { CrawlSourcePreviewInputSchema } from "@/lib/schemas/crawl-source-preview";
import { previewCrawlSource } from "@oddly-even/kravla";
import { crawlerRuntime } from "@/lib/crawler-runtime";

export const dynamic = "force-dynamic";

/**
 * Pure read-only probe of an external URL. Independent of any Collection —
 * operators use this to decide whether a site is even worth ingesting
 * (robots.txt disallow, seed unreachable, no sitemap, etc.) before
 * registering a CrawlSource. Creates no rows.
 */
export async function POST(request: Request) {
  const { denied } = await requireCanApi("read", "Source");
  if (denied) return denied;

  const parsed = CrawlSourcePreviewInputSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "validation", issues: parsed.error.issues }, { status: 400 });
  }

  const result = await previewCrawlSource(parsed.data, crawlerRuntime());
  return NextResponse.json(result);
}
