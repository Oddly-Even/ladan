import { NextResponse } from "next/server";
import { withAudit } from "@/lib/audit/audited";
import { authorizeSourceBearer } from "@/lib/api/source-bearer";
import { readJsonBounded } from "@/lib/api/body-limit";
import { publicErrorMessage } from "@/lib/api/errors";
import { loadConfig } from "@/lib/config";

// One bulk request buffers at most this much JSON. A full batch of maximal
// documents exceeds it — the answer is more, smaller batches, which the
// pusher needs for the 429 backpressure contract anyway.
const BULK_MAX_BODY_BYTES = 64 * 1024 * 1024;
import { SourceDocumentBulkUpsertSchema } from "@/lib/schemas/data-source";
import {
  pendingPushDocCount,
  resolvePushCtx,
  upsertPushDocumentRaw,
} from "@/lib/data-sources/documents";
import { enqueuePushDrain } from "@/lib/queue/file-ingest-queue";

export const dynamic = "force-dynamic";

type Params = Promise<{ id: string }>;

type ItemResult =
  | { externalId: string; status: "accepted" | "unchanged"; id: string; ignoredTags?: string[] }
  | { externalId: string; status: "rejected"; error: string };

/**
 * Bulk push: accept up to `PUSH_MAX_BATCH` documents in one request. Each item
 * is a cheap raw upsert (no provider call); the drain job embeds them out of
 * band. Per-item failures are reported in `results` without aborting the batch.
 * One drain job is enqueued for the whole request.
 */
export async function POST(request: Request, ctx: { params: Params }) {
  const { id } = await ctx.params;
  const auth = await authorizeSourceBearer(request, id);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  const resolved = auth.key;

  const body = await readJsonBounded(request, BULK_MAX_BODY_BYTES);
  if (!body.ok) {
    return NextResponse.json({ error: body.error }, { status: body.status });
  }
  const parsed = SourceDocumentBulkUpsertSchema.safeParse(body.value);
  if (!parsed.success) {
    return NextResponse.json({ error: "validation", issues: parsed.error.issues }, { status: 400 });
  }

  const cfg = loadConfig();
  const { documents } = parsed.data;
  if (documents.length > cfg.PUSH_MAX_BATCH) {
    return NextResponse.json(
      { error: `batch too large: ${documents.length} > PUSH_MAX_BATCH (${cfg.PUSH_MAX_BATCH})` },
      { status: 413 },
    );
  }

  // Backpressure: let a client streaming an entire CMS self-throttle instead of
  // growing the pending backlog unboundedly. Measures real outstanding work
  // (pending rows), not BullMQ queue depth (the drain queue is coalesced).
  if ((await pendingPushDocCount()) > cfg.PUSH_MAX_QUEUE_DEPTH) {
    return NextResponse.json(
      { error: "push backlog saturated, retry later" },
      { status: 429, headers: { "Retry-After": "30" } },
    );
  }

  try {
    const pushCtx = await resolvePushCtx(id);
    if (pushCtx.paused) {
      return NextResponse.json({ error: "source paused" }, { status: 409 });
    }
    const result = await withAudit(
      {
        action: "data_source.document.bulk_upsert",
        actorKind: "api-key",
        actorRef: resolved.apiKeyId,
        targetType: "data_source",
        targetId: id,
        // Counts only — never the document bodies (keeps the hash-chained audit
        // log bounded).
        params: { dataSourceId: id, count: documents.length },
      },
      async () => {
        const results: ItemResult[] = [];
        const counts = { accepted: 0, unchanged: 0, rejected: 0 };
        const seen = new Set<string>();
        let anyNeedsDrain = false;

        for (const doc of documents) {
          if (seen.has(doc.externalId)) {
            results.push({
              externalId: doc.externalId,
              status: "rejected",
              error: "duplicate externalId in batch",
            });
            counts.rejected++;
            continue;
          }
          seen.add(doc.externalId);
          try {
            const outcome = await upsertPushDocumentRaw(id, doc, pushCtx);
            results.push({
              externalId: doc.externalId,
              status: outcome.kind,
              id: outcome.id,
              ...(outcome.ignoredTags !== undefined ? { ignoredTags: outcome.ignoredTags } : {}),
            });
            counts[outcome.kind]++;
            if (outcome.needsDrain) anyNeedsDrain = true;
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            results.push({ externalId: doc.externalId, status: "rejected", error: message });
            counts.rejected++;
          }
        }

        // Wake the drain only if at least one row actually needs (re)embedding —
        // a pure folder-reorg batch (all presentational changes) enqueues nothing.
        if (anyNeedsDrain) await enqueuePushDrain(id);
        return { counts: { ...counts, total: documents.length }, results };
      },
    );
    return NextResponse.json(result, { status: 202 });
  } catch (err) {
    const message = publicErrorMessage(err);
    if (message.includes("not found"))
      return NextResponse.json({ error: message }, { status: 404 });
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
