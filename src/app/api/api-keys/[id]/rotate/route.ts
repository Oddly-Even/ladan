/**
 * `POST /api/api-keys/[id]/rotate` — admin REST, mint a fresh cleartext
 * for an existing key. Response carries the new `cleartext` exactly once;
 * the previous cleartext stops verifying on the next request.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireCanApi } from "@/lib/auth/authz";
import { rotateApiKey } from "@/lib/auth/api-keys";
import { withAudit } from "@/lib/audit/audited";

export const dynamic = "force-dynamic";

const ParamsSchema = z.object({ id: z.string().uuid() });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied } = await requireCanApi("manage", "ApiKey");
  if (denied) return denied;
  const parsed = ParamsSchema.safeParse(await params);
  if (!parsed.success) return NextResponse.json({ error: "invalid id" }, { status: 400 });

  const rotated = await withAudit(
    {
      action: "admin.api_key.rotate",
      targetType: "api_key",
      targetId: parsed.data.id,
      params: { id: parsed.data.id },
    },
    async () => rotateApiKey(parsed.data.id),
  );
  if (!rotated) return new Response(null, { status: 404 });
  return NextResponse.json(rotated);
}
