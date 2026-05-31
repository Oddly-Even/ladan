import { NextResponse } from "next/server";
import { z } from "zod";
import { requireCanApi } from "@/lib/auth/authz";
import { loadRun } from "@/lib/sources/crawl-runs";

const ParamsSchema = z.object({
  slug: z.string(),
  sourceId: z.uuid(),
  runId: z.uuid(),
});

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ slug: string; sourceId: string; runId: string }> },
) {
  const { denied } = await requireCanApi("read", "Source");
  if (denied) return denied;

  const parsed = ParamsSchema.safeParse(await params);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid params" }, { status: 400 });
  }

  const run = await loadRun(parsed.data.runId);
  if (!run || run.crawlSourceId !== parsed.data.sourceId) {
    return NextResponse.json({ error: "run not found" }, { status: 404 });
  }

  return NextResponse.json(run);
}
