import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth/admin-guard";
import { deleteProviderCredential } from "@/lib/providers/credentials";

const ParamsSchema = z.object({ id: z.uuid() });

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const denied = requireAdmin(request);
  if (denied) return denied;

  const parsed = ParamsSchema.safeParse(await params);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }

  const found = await deleteProviderCredential(parsed.data.id);
  return new Response(null, { status: found ? 204 : 404 });
}
