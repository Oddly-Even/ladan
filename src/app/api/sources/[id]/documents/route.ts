import { NextResponse } from "next/server";
import { withAudit } from "@/lib/audit/audited";
import { authorizeSourceBearer } from "@/lib/api/source-bearer";
import { SourceDocumentUpsertSchema } from "@/lib/schemas/data-source";
import { resolvePushCtx, upsertPushDocumentRaw } from "@/lib/data-sources/documents";
import { enqueuePushDrain } from "@/lib/queue/file-ingest-queue";

export const dynamic = "force-dynamic";

type Params = Promise<{ id: string }>;

/**
 * Single document upsert. Cheap raw write only — NO provider call: the row is
 * written as `pending` and the file-ingest worker's drain job chunks + embeds
 * it out of band. Returns 202 with `status: "pending" | "unchanged"`
 * (`unchanged` ⇒ the content hash matched, so nothing was written).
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

  const parsed = SourceDocumentUpsertSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "validation", issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const pushCtx = await resolvePushCtx(id);
    if (pushCtx.paused) {
      return NextResponse.json({ error: "source paused" }, { status: 409 });
    }
    const outcome = await withAudit(
      {
        action: "data_source.document.upsert",
        actorKind: "api-key",
        actorRef: resolved.apiKeyId,
        targetType: "source_document",
        resolveTargetId: (o) => o.id,
        params: { dataSourceId: id, externalId: parsed.data.externalId },
      },
      async () => upsertPushDocumentRaw(id, parsed.data, pushCtx),
    );
    // Only wake the drain when (re)embedding is actually needed. A
    // presentational-only re-push (e.g. a folder move) is `accepted` but
    // `needsDrain: false` — the row updated in place and stays `ready`.
    if (outcome.needsDrain) await enqueuePushDrain(id);
    return NextResponse.json(
      { id: outcome.id, externalId: outcome.externalId, status: outcome.status },
      { status: 202 },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("not found"))
      return NextResponse.json({ error: message }, { status: 404 });
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
