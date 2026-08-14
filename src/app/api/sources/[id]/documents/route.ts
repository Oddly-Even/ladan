import { NextResponse } from "next/server";
import { withAudit } from "@/lib/audit/audited";
import { authorizeSourceBearer } from "@/lib/api/source-bearer";
import { readJsonBounded } from "@/lib/api/body-limit";
import { publicErrorMessage } from "@/lib/api/errors";
import { SourceDocumentUpsertSchema } from "@/lib/schemas/data-source";

// Generous envelope over the schema's per-field caps (MAX_DOCUMENT_CHARS of
// content + metadata + JSON escaping) — bounds what one request can buffer.
const SINGLE_DOC_MAX_BODY_BYTES = 8 * 1024 * 1024;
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
  const auth = await authorizeSourceBearer(request, id);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  const resolved = auth.key;

  const body = await readJsonBounded(request, SINGLE_DOC_MAX_BODY_BYTES);
  if (!body.ok) {
    return NextResponse.json({ error: body.error }, { status: body.status });
  }
  const parsed = SourceDocumentUpsertSchema.safeParse(body.value);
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
      {
        id: outcome.id,
        externalId: outcome.externalId,
        status: outcome.status,
        ...(outcome.ignoredTags !== undefined ? { ignoredTags: outcome.ignoredTags } : {}),
      },
      { status: 202 },
    );
  } catch (err) {
    const message = publicErrorMessage(err);
    if (message.includes("not found"))
      return NextResponse.json({ error: message }, { status: 404 });
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
