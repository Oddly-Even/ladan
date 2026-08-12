/**
 * `PUT /api/api-keys/[id]/data-sources` — replace the data-source grants for a
 * key. This scopes a restricted key to specific push data sources. An `all`
 * key already reaches every source, so grants are only meaningful for
 * `restricted` keys.
 *
 * Routed through `setApiKeyDataSourcesCommand`, so a source-clamped caller
 * cannot widen the push-source axis through this surface.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { authzFromSessionApi } from "@/lib/auth/authz";
import { setApiKeyDataSourcesCommand } from "@/lib/commands/api-keys";
import { ApiKeyDataSourcesUpdateSchema } from "@/lib/schemas/data-source";
import { respondFromCommand, validationError } from "../../_respond";

export const dynamic = "force-dynamic";

const ParamsSchema = z.object({ id: z.string().uuid() });
const BodySchema = ApiKeyDataSourcesUpdateSchema;

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { authz, denied } = await authzFromSessionApi();
  if (denied) return denied;
  const parsed = ParamsSchema.safeParse(await params);
  if (!parsed.success) return NextResponse.json({ error: "invalid id" }, { status: 400 });

  const body = BodySchema.safeParse(await request.json());
  if (!body.success) return validationError(body.error.issues);

  return respondFromCommand(
    () => setApiKeyDataSourcesCommand(authz!, parsed.data.id, body.data.dataSourceIds),
    (dataSourceIds) => NextResponse.json({ dataSourceIds }),
  );
}
