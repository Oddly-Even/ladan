/**
 * `/api/api-keys/[id]` — admin REST for a single key.
 *  - `GET` returns the key + its scope rows.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireCanApi } from "@/lib/auth/authz";
import { loadApiKeyWithScope } from "@/lib/auth/api-keys";

export const dynamic = "force-dynamic";

const ParamsSchema = z.object({ id: z.string().uuid() });

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied } = await requireCanApi("manage", "ApiKey");
  if (denied) return denied;
  const parsed = ParamsSchema.safeParse(await params);
  if (!parsed.success) return NextResponse.json({ error: "invalid id" }, { status: 400 });
  const row = await loadApiKeyWithScope(parsed.data.id);
  if (!row) return new Response(null, { status: 404 });
  return NextResponse.json(row);
}
