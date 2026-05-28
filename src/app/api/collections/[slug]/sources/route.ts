import { NextResponse } from "next/server";
import { requireSessionApi } from "@/lib/auth/session";
import { withAudit } from "@/lib/audit/audited";
import { CrawlSourceCreateSchema } from "@/lib/schemas/crawl-source";
import {
  createCrawlSourceForCollection,
  listCrawlSourcesForCollection,
} from "@/lib/sources/crawl-sources";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { denied } = await requireSessionApi();
  if (denied) return denied;

  const { slug } = await params;
  const parsed = CrawlSourceCreateSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "validation", issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const { source, reused } = await withAudit(
      {
        action: "admin.crawl_source.create",
        targetType: "crawl_source",
        params: { collectionSlug: slug, ...parsed.data },
      },
      async () => createCrawlSourceForCollection(slug, parsed.data),
    );
    return NextResponse.json(source, { status: reused ? 200 : 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("not found")) {
      return NextResponse.json({ error: message }, { status: 404 });
    }
    throw err;
  }
}

export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { denied } = await requireSessionApi();
  if (denied) return denied;

  const { slug } = await params;
  const items = await listCrawlSourcesForCollection(slug);
  return NextResponse.json({ items });
}
