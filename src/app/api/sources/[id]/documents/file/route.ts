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
import { withAudit } from "@/lib/audit/audited";
import { performUpload, UploadError } from "@/lib/files/upload";

export const dynamic = "force-dynamic";

type Params = Promise<{ id: string }>;

export async function POST(request: Request, ctx: { params: Params }) {
  const { id } = await ctx.params;
  const resolved = await authorizeSourceBearer(request, id);
  if (!resolved) {
    return NextResponse.json(
      { error: "missing, invalid, or out-of-scope bearer" },
      { status: 401 },
    );
  }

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

  let form: FormData;
  try {
    form = await request.formData();
  } catch (err) {
    return NextResponse.json(
      {
        error: "invalid multipart/form-data",
        detail: err instanceof Error ? err.message : String(err),
      },
      { status: 400 },
    );
  }

  const fileField = form.get("file");
  if (!(fileField instanceof File)) {
    return NextResponse.json(
      { error: "missing `file` form field (multipart/form-data)" },
      { status: 400 },
    );
  }

  try {
    const result = await withAudit(
      {
        action: "data_source.document.upsert",
        actorKind: "api-key",
        actorRef: resolved.apiKeyId,
        targetType: "uploaded_file",
        params: { dataSourceId: id, name: fileField.name, mimeType: fileField.type },
      },
      async () => performUpload(src.slug, fileField, { dataSourceId: id }),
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
