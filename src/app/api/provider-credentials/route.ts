import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { listProviderCredentials } from "@/lib/providers/credentials";

export const dynamic = "force-dynamic";

export async function GET(_request: Request) {
  const { denied } = await requireCanApi("manage", "Provider");
  if (denied) return denied;

  const items = await listProviderCredentials();
  return NextResponse.json({ items });
}
