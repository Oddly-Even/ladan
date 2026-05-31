import { NextResponse } from "next/server";
import { z } from "zod";
import { requireCanApi } from "@/lib/auth/authz";
import { deleteCrawlSource } from "@/lib/sources/crawl-sources";

const ParamsSchema = z.object({ id: z.uuid() });

export const dynamic = "force-dynamic";

/**
 * Hard-delete a CrawlSource (and cascade-delete its crawl_runs + pages +
 * chunks + chunk_embeddings). Only allowed when no Collection still
 * references the source — operator must delete or unlink the referencing
 * Collection(s) first.
 */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied } = await requireCanApi("update", "Source");
  if (denied) return denied;

  const parsed = ParamsSchema.safeParse(await params);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }

  const result = await deleteCrawlSource(parsed.data.id);
  switch (result.kind) {
    case "deleted":
      return new Response(null, { status: 204 });
    case "not-found":
      return NextResponse.json({ error: "not found" }, { status: 404 });
    case "still-linked":
      return NextResponse.json(
        {
          error: "source is still linked to one or more Collections",
          linkedCollectionIds: result.linkedCollectionIds,
          hint: "delete the referencing Collection(s) first, then retry",
        },
        { status: 409 },
      );
  }
}
