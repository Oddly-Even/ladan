import { NextResponse } from "next/server";
import { withAudit } from "@/lib/audit/audited";
import { authorizeSourceBearer } from "@/lib/api/source-bearer";
import { SyncCompleteSchema } from "@/lib/schemas/data-source";
import { resolvePushCtx, sweepUnseenPushDocuments } from "@/lib/data-sources/documents";

export const dynamic = "force-dynamic";

type Params = Promise<{ id: string }>;

/**
 * Close out a full re-sync: delete every document in this push source not seen
 * since `since` (the watermark the client recorded before it started pushing).
 * Each push bumps `last_seen_at`, so the leftovers are exactly the documents
 * removed upstream. With `dryRun` the count is reported but nothing is deleted.
 * Returns 202; the chunk deletion reconciles out of band like a per-document
 * delete.
 */
export async function POST(request: Request, ctx: { params: Params }) {
  const { id } = await ctx.params;
  const resolved = await authorizeSourceBearer(request, id);
  if (!resolved) {
    return NextResponse.json(
      { error: "missing, invalid, or out-of-scope bearer" },
      { status: 401 },
    );
  }

  const parsed = SyncCompleteSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "validation", issues: parsed.error.issues }, { status: 400 });
  }

  try {
    // Validates the source exists and is a push source (404 otherwise).
    await resolvePushCtx(id);
    const since = new Date(parsed.data.since);
    const dryRun = parsed.data.dryRun ?? false;
    const result = await withAudit(
      {
        action: "data_source.document.sync_sweep",
        actorKind: "api-key",
        actorRef: resolved.apiKeyId,
        targetType: "data_source",
        targetId: id,
        // Metadata only — never document bodies (keeps the hash-chained audit log bounded).
        params: { dataSourceId: id, since: parsed.data.since, dryRun },
      },
      async () => sweepUnseenPushDocuments(id, since, { dryRun }),
    );
    return NextResponse.json(
      { dataSourceId: id, deleted: result.deleted, dryRun: result.dryRun },
      { status: 202 },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("not found"))
      return NextResponse.json({ error: message }, { status: 404 });
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
