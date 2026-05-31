import { NextResponse } from "next/server";
import { z } from "zod";
import { requireCanApi } from "@/lib/auth/authz";
import { loadCrawlSourceInCollection } from "@/lib/sources/crawl-sources";
import { enqueueRun, listRunsForSource } from "@/lib/sources/crawl-runs";

const ParamsSchema = z.object({ slug: z.string(), sourceId: z.uuid() });

/**
 * Optional body for the manual "crawl now" endpoint. `force: true` skips
 * the conditional-GET cache hints so every URL is re-downloaded — useful
 * for debugging stale CDN responses that still return 304.
 */
const RunBodySchema = z.object({ force: z.boolean().optional() }).optional();

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ slug: string; sourceId: string }> },
) {
  const { denied } = await requireCanApi("update", "Source");
  if (denied) return denied;

  const parsed = ParamsSchema.safeParse(await params);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid params" }, { status: 400 });
  }

  // Body is optional — older callers POST with no body, get default behavior.
  let force: boolean | undefined;
  const contentLength = request.headers.get("content-length");
  if (contentLength && contentLength !== "0") {
    try {
      const body = await request.json();
      const bodyParsed = RunBodySchema.safeParse(body);
      if (!bodyParsed.success) {
        return NextResponse.json(
          { error: "validation", issues: bodyParsed.error.issues },
          { status: 400 },
        );
      }
      force = bodyParsed.data?.force;
    } catch {
      // Empty/invalid JSON → treat as no body.
    }
  }

  const source = await loadCrawlSourceInCollection(parsed.data.slug, parsed.data.sourceId);
  if (!source) {
    return NextResponse.json({ error: "source not found in this collection" }, { status: 404 });
  }

  const run = await enqueueRun(source.id, { force });
  if (!run) {
    return NextResponse.json({ error: "A run is already queued or in progress" }, { status: 409 });
  }
  return NextResponse.json(run, { status: 202 });
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ slug: string; sourceId: string }> },
) {
  const { denied } = await requireCanApi("read", "Source");
  if (denied) return denied;

  const parsed = ParamsSchema.safeParse(await params);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid params" }, { status: 400 });
  }

  const source = await loadCrawlSourceInCollection(parsed.data.slug, parsed.data.sourceId);
  if (!source) {
    return NextResponse.json({ error: "source not found in this collection" }, { status: 404 });
  }

  const items = await listRunsForSource(source.id);
  return NextResponse.json({ items });
}
