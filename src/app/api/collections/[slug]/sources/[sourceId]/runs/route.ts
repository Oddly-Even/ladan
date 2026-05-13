import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth/admin-guard";
import { loadCrawlSourceInCollection } from "@/lib/sources/crawl-sources";
import { enqueueRun, listRunsForSource } from "@/lib/sources/crawl-runs";

const ParamsSchema = z.object({ slug: z.string(), sourceId: z.uuid() });

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ slug: string; sourceId: string }> },
) {
  const denied = requireAdmin(request);
  if (denied) return denied;

  const parsed = ParamsSchema.safeParse(await params);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid params" }, { status: 400 });
  }

  const source = await loadCrawlSourceInCollection(parsed.data.slug, parsed.data.sourceId);
  if (!source) {
    return NextResponse.json(
      { error: "source not found in this collection" },
      { status: 404 },
    );
  }

  const run = await enqueueRun(source.id);
  return NextResponse.json(run, { status: 202 });
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ slug: string; sourceId: string }> },
) {
  const denied = requireAdmin(request);
  if (denied) return denied;

  const parsed = ParamsSchema.safeParse(await params);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid params" }, { status: 400 });
  }

  const source = await loadCrawlSourceInCollection(parsed.data.slug, parsed.data.sourceId);
  if (!source) {
    return NextResponse.json(
      { error: "source not found in this collection" },
      { status: 404 },
    );
  }

  const items = await listRunsForSource(source.id);
  return NextResponse.json({ items });
}
