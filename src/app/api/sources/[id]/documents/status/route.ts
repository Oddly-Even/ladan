import { NextResponse } from "next/server";
import { authorizeSourceBearer } from "@/lib/api/source-bearer";
import { pendingPushDocCount, pushSourceProgress } from "@/lib/data-sources/documents";

export const dynamic = "force-dynamic";

type Params = Promise<{ id: string }>;

/**
 * Ingest progress for a push data source: per-status document counts for this
 * source plus the global pending backlog (the backpressure signal the bulk
 * endpoint enforces). Read-only — no audit entry.
 */
export async function GET(request: Request, ctx: { params: Params }) {
  const { id } = await ctx.params;
  // Read-only: scope + apiAccess suffice; no `ingest` capability needed, so a
  // monitoring-only grant can poll progress.
  const auth = await authorizeSourceBearer(request, id, { mutating: false });
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const progress = await pushSourceProgress(id);
  const pendingTotal = await pendingPushDocCount();
  return NextResponse.json({ ...progress, pendingTotal });
}
