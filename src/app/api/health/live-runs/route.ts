/**
 * `GET /api/health/live-runs` — operator-only JSON feed of in-flight runs.
 * Polled at ~5s from the Health page's live-runs table. Read-only;
 * no audit row (we don't audit reads).
 */
import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { listLiveRuns } from "@/lib/health/live-runs";

export const dynamic = "force-dynamic";

export async function GET() {
  const { denied } = await requireCanApi("read", "Health");
  if (denied) return denied;

  const rows = await listLiveRuns();
  return NextResponse.json({
    items: rows.map((r) => ({
      runId: r.runId,
      crawlSourceId: r.crawlSourceId,
      sourceUrl: r.sourceUrl,
      status: r.status,
      startedAt: r.startedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      elapsedMs: r.elapsedMs,
    })),
  });
}
