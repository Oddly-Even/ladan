/**
 * `POST /api/api-keys/[id]/rotate` — admin REST, mint a fresh cleartext
 * for an existing key. Response carries the new `cleartext` exactly once;
 * the previous cleartext stops verifying on the next request.
 *
 * Routed through `rotateApiKeyCommand`, so the two refusals that make rotation
 * safe apply here too: a service channel's grant rotates from its service
 * (`rotate_service_channel`, which knows whether the bearer must be
 * re-installed downstream), and a provisioned standalone grant rotates through
 * `sync_grant_provisioning` (which rotates and installs atomically). Rotating
 * either one raw would silently break a live integration.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { authzFromSessionApi } from "@/lib/auth/authz";
import { rotateApiKeyCommand } from "@/lib/commands/api-keys";
import { respondFromCommand } from "../../_respond";

export const dynamic = "force-dynamic";

const ParamsSchema = z.object({ id: z.string().uuid() });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { authz, denied } = await authzFromSessionApi();
  if (denied) return denied;
  const parsed = ParamsSchema.safeParse(await params);
  if (!parsed.success) return NextResponse.json({ error: "invalid id" }, { status: 400 });

  return respondFromCommand(
    () => rotateApiKeyCommand(authz!, parsed.data.id),
    (rotated) => NextResponse.json(rotated),
  );
}
