/**
 * `POST /api/api-keys/[id]/revoke` — admin REST, mark an api_key revoked.
 * Subsequent `resolveApiKey` lookups for this key's cleartext return null.
 *
 * Routed through `revokeApiKeyCommand`, which refuses a service channel's grant:
 * revoking one behind the service's back leaves a dead channel the service still
 * believes is live. Unpublish it from the service instead.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { authzFromSessionApi } from "@/lib/auth/authz";
import { revokeApiKeyCommand } from "@/lib/commands/api-keys";
import { respondFromCommand } from "../../_respond";

export const dynamic = "force-dynamic";

const ParamsSchema = z.object({ id: z.string().uuid() });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { authz, denied } = await authzFromSessionApi();
  if (denied) return denied;
  const parsed = ParamsSchema.safeParse(await params);
  if (!parsed.success) return NextResponse.json({ error: "invalid id" }, { status: 400 });

  return respondFromCommand(
    () => revokeApiKeyCommand(authz!, parsed.data.id),
    (revoked) => NextResponse.json(revoked),
  );
}
