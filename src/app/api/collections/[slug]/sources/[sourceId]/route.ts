/**
 * `/api/collections/[slug]/sources/[sourceId]` — patch + unlink a CrawlSource.
 *
 * Scoped to a Collection: the `slug` segment isn't just routing — it gates
 * access. PATCHing or DELETEing a `sourceId` that isn't linked to `slug`
 * returns 404, even if the source exists in another Collection. Prevents
 * cross-collection ID guessing.
 *
 * Auth: operator session. Matches every other admin-management route
 * under /api/collections/**.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireCanApi } from "@/lib/auth/authz";
import { withAudit } from "@/lib/audit/audited";
import { CrawlSourceUpdateSchema } from "@/lib/schemas/crawl-source";
import {
  loadCrawlSourceInCollection,
  unlinkSourceFromCollection,
  updateCrawlSource,
} from "@/lib/sources/crawl-sources";

const ParamsSchema = z.object({ slug: z.string(), sourceId: z.uuid() });

export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ slug: string; sourceId: string }> },
) {
  const { denied } = await requireCanApi("update", "Source");
  if (denied) return denied;

  const paramsParsed = ParamsSchema.safeParse(await params);
  if (!paramsParsed.success) {
    return NextResponse.json({ error: "invalid params" }, { status: 400 });
  }
  const { slug, sourceId } = paramsParsed.data;

  const bodyParsed = CrawlSourceUpdateSchema.safeParse(await request.json());
  if (!bodyParsed.success) {
    return NextResponse.json(
      { error: "validation", issues: bodyParsed.error.issues },
      { status: 400 },
    );
  }

  const scoped = await loadCrawlSourceInCollection(slug, sourceId);
  if (!scoped) {
    return NextResponse.json({ error: "source not found in this collection" }, { status: 404 });
  }

  const updated = await withAudit(
    {
      action: "admin.crawl_source.update",
      actorKind: "system",
      actorRef: "sources-api",
      targetType: "crawl_source",
      targetId: sourceId,
      params: { collectionSlug: slug, ...bodyParsed.data },
    },
    async () => updateCrawlSource(sourceId, bodyParsed.data),
  );

  if (!updated) {
    // Race: scope guard passed but the row was deleted between checks. Surface as 404.
    return NextResponse.json({ error: "source not found" }, { status: 404 });
  }
  return NextResponse.json(updated);
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ slug: string; sourceId: string }> },
) {
  const { denied } = await requireCanApi("update", "Source");
  if (denied) return denied;

  const paramsParsed = ParamsSchema.safeParse(await params);
  if (!paramsParsed.success) {
    return NextResponse.json({ error: "invalid params" }, { status: 400 });
  }
  const { slug, sourceId } = paramsParsed.data;

  const result = await withAudit(
    {
      action: "admin.crawl_source.update",
      actorKind: "system",
      actorRef: "sources-api",
      targetType: "crawl_source",
      targetId: sourceId,
      params: { subtype: "unlink", collectionSlug: slug },
    },
    async () => unlinkSourceFromCollection(slug, sourceId),
  );

  switch (result.kind) {
    case "unlinked":
      return NextResponse.json({
        unlinked: true,
        deleted: false,
        remainingLinkCount: result.remainingLinkCount,
      });
    case "unlinked-and-deleted":
      return NextResponse.json({
        unlinked: true,
        deleted: true,
        remainingLinkCount: 0,
      });
    case "not-linked":
      return NextResponse.json({ error: "source not linked to this collection" }, { status: 404 });
  }
}
