import { NextResponse } from "next/server";
import { authorizeSourceBearer } from "@/lib/api/source-bearer";
import { withAudit } from "@/lib/audit/audited";
import { deletePushDocument } from "@/lib/data-sources/documents";
import { deleteUploadedFile, loadUploadedFileByExternalId } from "@/lib/files/uploaded-files";

export const dynamic = "force-dynamic";

type Params = Promise<{ id: string; externalId: string }>;

export async function DELETE(request: Request, ctx: { params: Params }) {
  const { id, externalId } = await ctx.params;
  const resolved = await authorizeSourceBearer(request, id);
  if (!resolved) {
    return NextResponse.json(
      { error: "missing, invalid, or out-of-scope bearer" },
      { status: 401 },
    );
  }

  const decodedExternalId = decodeURIComponent(externalId);
  const result = await withAudit(
    {
      action: "data_source.document.delete",
      actorKind: "api-key",
      actorRef: resolved.apiKeyId,
      targetType: "source_document",
      params: { dataSourceId: id, externalId: decodedExternalId },
    },
    async () => {
      // An externalId names either a JSON document (source_document) or a
      // binary one (uploaded_file, pushed via /documents/file) — the unique
      // indexes allow one of each, so try both branches.
      const doc = await deletePushDocument(id, decodedExternalId);
      const file = await loadUploadedFileByExternalId(id, decodedExternalId);
      const fileDeleted = file ? (await deleteUploadedFile(file.id)).deleted : false;
      return { deleted: doc.kind === "deleted" || fileDeleted };
    },
  );
  if (!result.deleted) {
    return NextResponse.json({ error: "document not found" }, { status: 404 });
  }
  return new Response(null, { status: 204 });
}
