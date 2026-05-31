import { NextResponse } from "next/server";
import { z } from "zod";
import { requireCanApi } from "@/lib/auth/authz";
import { deleteProviderCredential } from "@/lib/providers/credentials";

const ParamsSchema = z.object({ id: z.uuid() });

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied } = await requireCanApi("manage", "Provider");
  if (denied) return denied;

  const parsed = ParamsSchema.safeParse(await params);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }

  const result = await deleteProviderCredential(parsed.data.id);
  if (result.deleted) return new Response(null, { status: 204 });
  if (result.reason === "not_found") return new Response(null, { status: 404 });
  return NextResponse.json(
    {
      error: "in_use",
      message: "provider has models registered — delete those first",
      usage: result.usage,
    },
    { status: 409 },
  );
}
