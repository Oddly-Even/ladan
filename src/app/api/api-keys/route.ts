/**
 * `/api/api-keys` — admin REST surface for listing api_key rows. Mirrors
 * the operator-facing server actions in `src/app/actions/api-keys.ts`.
 *
 *  - `GET`  lists every key with its scope; no cleartext.
 */
import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { listApiKeys } from "@/lib/auth/api-keys";

export const dynamic = "force-dynamic";

export async function GET(_request: Request) {
  const { denied } = await requireCanApi("manage", "ApiKey");
  if (denied) return denied;
  const items = await listApiKeys();
  return NextResponse.json({ items });
}
