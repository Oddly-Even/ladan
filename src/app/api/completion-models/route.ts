import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { listCompletionModels } from "@/lib/providers/completion-models";

export const dynamic = "force-dynamic";

export async function GET(_request: Request) {
  const { denied } = await requireCanApi("manage", "Provider");
  if (denied) return denied;

  const items = await listCompletionModels();
  return NextResponse.json({ items });
}
