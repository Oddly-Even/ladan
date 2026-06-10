/**
 * `POST /api/sources/{id}/documents/file` — push a BINARY document (PDF,
 * DOCX, …) into a push data source. Unlike the JSON document endpoints, the
 * bytes route through the existing file-ingest extractor + worker; the
 * resulting `uploaded_file` is tagged with this data source so a connector's
 * Office/PDF items live under the same source wrapper as its text documents.
 * Searchable as `type: file` once extracted + reconciled.
 */
import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, dataSource } from "@/lib/db/schema";
import { authorizeSourceBearer } from "@/lib/api/source-bearer";
import { readFormDataBounded } from "@/lib/api/body-limit";
import { withAudit } from "@/lib/audit/audited";
import { performUpload, UploadError } from "@/lib/files/upload";
import { loadConfig } from "@/lib/config";

// Multipart envelope headroom on top of the file-byte cap (boundaries,
// part headers, the externalId field).
const MULTIPART_OVERHEAD_BYTES = 1024 * 1024;

export const dynamic = "force-dynamic";

type Params = Promise<{ id: string }>;

export async function POST(request: Request, ctx: { params: Params }) {
  const { id } = await ctx.params;
  const auth = await authorizeSourceBearer(request, id);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  const resolved = auth.key;

  const [src] = await db
    .select({ slug: collection.slug, paused: dataSource.paused })
    .from(dataSource)
    .innerJoin(collection, eq(collection.id, dataSource.collectionId))
    .where(and(eq(dataSource.id, id), eq(dataSource.kind, "push")))
    .limit(1);
  if (!src) {
    return NextResponse.json({ error: "push data source not found" }, { status: 404 });
  }
  if (src.paused) {
    return NextResponse.json({ error: "source paused" }, { status: 409 });
  }

  // Bounded read BEFORE parsing: without it the whole body is buffered into
  // memory before performUpload's MAX_UPLOAD_BYTES check ever runs.
  const formResult = await readFormDataBounded(
    request,
    loadConfig().MAX_UPLOAD_BYTES + MULTIPART_OVERHEAD_BYTES,
  );
  if (!formResult.ok) {
    return NextResponse.json({ error: formResult.error }, { status: formResult.status });
  }
  const form = formResult.value;

  const fileField = form.get("file");
  if (!(fileField instanceof File)) {
    return NextResponse.json(
      { error: "missing `file` form field (multipart/form-data)" },
      { status: 400 },
    );
  }

  // Optional pusher-supplied identity — same bounds as the JSON path's
  // SourceDocumentUpsertSchema.externalId. Enables upsert-in-place and
  // DELETE /documents/{externalId} for binary documents.
  const externalIdField = form.get("externalId");
  if (
    externalIdField !== null &&
    (typeof externalIdField !== "string" ||
      externalIdField.length < 1 ||
      externalIdField.length > 500)
  ) {
    return NextResponse.json(
      { error: "`externalId` must be a string of 1-500 characters" },
      { status: 400 },
    );
  }
  const externalId = externalIdField ?? undefined;

  try {
    const result = await withAudit(
      {
        action: "data_source.document.upsert",
        actorKind: "api-key",
        actorRef: resolved.apiKeyId,
        targetType: "uploaded_file",
        params: { dataSourceId: id, name: fileField.name, mimeType: fileField.type, externalId },
      },
      async () => performUpload(src.slug, fileField, { dataSourceId: id, externalId }),
    );
    return NextResponse.json(result, { status: 202 });
  } catch (err) {
    if (err instanceof UploadError) {
      return NextResponse.json(
        { error: err.message, ...(err.extra ?? {}) },
        { status: err.status },
      );
    }
    throw err;
  }
}
