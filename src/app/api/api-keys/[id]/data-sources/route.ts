/**
 * `PUT /api/api-keys/[id]/data-sources` — replace the data-source grants for a
 * key. This scopes a restricted key to specific push data sources. An `all`
 * key already reaches every source, so grants are only meaningful for
 * `restricted` keys.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireCanApi } from "@/lib/auth/authz";
import { setApiKeyDataSources } from "@/lib/auth/api-keys";
import { withAudit } from "@/lib/audit/audited";
import { ApiKeyDataSourcesUpdateSchema } from "@/lib/schemas/data-source";

export const dynamic = "force-dynamic";

const ParamsSchema = z.object({ id: z.string().uuid() });
const BodySchema = ApiKeyDataSourcesUpdateSchema;

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied } = await requireCanApi("manage", "ApiKey");
  if (denied) return denied;
  const parsed = ParamsSchema.safeParse(await params);
  if (!parsed.success) return NextResponse.json({ error: "invalid id" }, { status: 400 });

  const body = BodySchema.safeParse(await request.json());
  if (!body.success) {
    return NextResponse.json({ error: "validation", issues: body.error.issues }, { status: 400 });
  }

  const result = await withAudit(
    {
      action: "admin.api_key.set_data_sources",
      targetType: "api_key",
      targetId: parsed.data.id,
      params: { dataSourceIds: body.data.dataSourceIds },
    },
    async () => setApiKeyDataSources(parsed.data.id, body.data.dataSourceIds),
  );

  if (!result) return new Response(null, { status: 404 });
  return NextResponse.json({ dataSourceIds: result });
}
