import { NextResponse } from "next/server";
import { apiKeyHasAccessToDataSource, resolveApiKey } from "@/lib/auth/api-keys";
import { withAudit } from "@/lib/audit/audited";
import { SourceDocumentUpsertSchema } from "@/lib/schemas/data-source";
import { upsertPushDocument } from "@/lib/data-sources/documents";

export const dynamic = "force-dynamic";

type Params = Promise<{ id: string }>;

async function authorize(request: Request, dataSourceId: string) {
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return null;
  const resolved = await resolveApiKey(header.slice("Bearer ".length).trim());
  if (!resolved?.apiAccess) return null;
  if (!(await apiKeyHasAccessToDataSource(resolved.apiKeyId, dataSourceId))) return null;
  return resolved;
}

export async function POST(request: Request, ctx: { params: Params }) {
  const { id } = await ctx.params;
  const resolved = await authorize(request, id);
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
    const doc = await withAudit(
      {
        action: "data_source.document.upsert",
        actorKind: "api-key",
        actorRef: resolved.apiKeyId,
        targetType: "source_document",
        params: { dataSourceId: id, ...parsed.data },
      },
      async () => upsertPushDocument(id, parsed.data),
    );
    return NextResponse.json(doc, { status: 202 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("not found"))
      return NextResponse.json({ error: message }, { status: 404 });
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
