import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { withAudit } from "@/lib/audit/audited";
import { CollectionSourceCreateSchema } from "@/lib/schemas/data-source";
import {
  createCrawlSourceForCollection,
  listCrawlSourcesForCollection,
} from "@/lib/sources/crawl-sources";
import { createPushDataSourceForCollection } from "@/lib/data-sources/data-sources";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { denied } = await requireCanApi("update", "Source");
  if (denied) return denied;

  const { slug } = await params;
  const parsed = CollectionSourceCreateSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "validation", issues: parsed.error.issues }, { status: 400 });
  }

  try {
    if (!("url" in parsed.data)) {
      const pushInput = { name: parsed.data.name, slug: parsed.data.slug };
      const source = await withAudit(
        {
          action: "admin.data_source.create",
          targetType: "data_source",
          params: { collectionSlug: slug, ...parsed.data },
        },
        async () => createPushDataSourceForCollection(slug, pushInput),
      );
      return NextResponse.json(source, { status: 201 });
    }
    const { kind: _kind, ...webInput } = parsed.data;
    const { source, reused } = await withAudit(
      {
        action: "admin.crawl_source.create",
        targetType: "crawl_source",
        params: { collectionSlug: slug, ...webInput },
      },
      async () => createCrawlSourceForCollection(slug, webInput),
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
  const { denied } = await requireCanApi("read", "Source");
  if (denied) return denied;

  const { slug } = await params;
  const items = await listCrawlSourcesForCollection(slug);
  return NextResponse.json({ items });
}
