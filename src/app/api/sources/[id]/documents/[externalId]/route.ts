import { NextResponse } from "next/server";
import { apiKeyHasAccessToDataSource, resolveApiKey } from "@/lib/auth/api-keys";
import { withAudit } from "@/lib/audit/audited";
import { deletePushDocument } from "@/lib/data-sources/documents";

export const dynamic = "force-dynamic";

type Params = Promise<{ id: string; externalId: string }>;

async function authorize(request: Request, dataSourceId: string) {
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return null;
  const resolved = await resolveApiKey(header.slice("Bearer ".length).trim());
  if (!resolved?.apiAccess) return null;
  if (!(await apiKeyHasAccessToDataSource(resolved.apiKeyId, dataSourceId))) return null;
  return resolved;
}

export async function DELETE(request: Request, ctx: { params: Params }) {
  const { id, externalId } = await ctx.params;
  const resolved = await authorize(request, id);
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
    async () => deletePushDocument(id, decodedExternalId),
  );
  if (result.kind === "not-found") {
    return NextResponse.json({ error: "document not found" }, { status: 404 });
  }
  return new Response(null, { status: 204 });
}
