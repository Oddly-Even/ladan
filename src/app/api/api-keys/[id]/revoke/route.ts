/**
 * `POST /api/api-keys/[id]/revoke` — admin REST, mark an api_key revoked.
 * Subsequent `resolveApiKey` lookups for this key's cleartext return null.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireCanApi } from "@/lib/auth/authz";
import { revokeApiKey } from "@/lib/auth/api-keys";
import { withAudit } from "@/lib/audit/audited";

export const dynamic = "force-dynamic";

const ParamsSchema = z.object({ id: z.string().uuid() });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied } = await requireCanApi("manage", "ApiKey");
  if (denied) return denied;
  const parsed = ParamsSchema.safeParse(await params);
  if (!parsed.success) return NextResponse.json({ error: "invalid id" }, { status: 400 });

  const revoked = await withAudit(
    {
      action: "admin.api_key.revoke",
      targetType: "api_key",
      targetId: parsed.data.id,
      params: { id: parsed.data.id },
    },
    async () => revokeApiKey(parsed.data.id),
  );
  if (!revoked) return new Response(null, { status: 404 });
  return NextResponse.json(revoked);
}
