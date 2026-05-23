import { NextResponse } from "next/server";
import { requireSessionApi } from "@/lib/auth/session";
import { ProviderCredentialCreateSchema } from "@/lib/schemas/provider-credential";
import { createProviderCredential, listProviderCredentials } from "@/lib/providers/credentials";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const { denied } = await requireSessionApi();
  if (denied) return denied;

  const parsed = ProviderCredentialCreateSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "validation", issues: parsed.error.issues }, { status: 400 });
  }

  const row = await createProviderCredential(parsed.data);
  return NextResponse.json(row, { status: 201 });
}

export async function GET(_request: Request) {
  const { denied } = await requireSessionApi();
  if (denied) return denied;

  const items = await listProviderCredentials();
  return NextResponse.json({ items });
}
