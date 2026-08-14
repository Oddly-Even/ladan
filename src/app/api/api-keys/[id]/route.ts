/**
 * `/api/api-keys/[id]` — admin REST for a single key.
 *  - `GET`    returns the key + its scope rows.
 *  - `PATCH`  updates name and/or scope.
 *  - `DELETE` removes the row.
 *
 * Thin adapters over the command layer, so the ownership guard
 * (`GRANT_SERVICE_OWNED` on a service channel), the caller-ceiling attenuation,
 * and the audit rows are the same ones the UI and the MCP tools get. `PATCH`
 * runs the two mutations as the two commands they are, so the audit trail shows
 * `admin.api_key.update` and `admin.api_key.set_scope` separately rather than
 * one row standing for both.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { authzFromSessionApi } from "@/lib/auth/authz";
import {
  ApiKeyScopeSchema,
  deleteApiKeyCommand,
  loadApiKeyCommand,
  setApiKeyScopeCommand,
  updateApiKeyCommand,
} from "@/lib/commands/api-keys";
import { respondFromCommand, validationError } from "../_respond";

export const dynamic = "force-dynamic";

const ParamsSchema = z.object({ id: z.string().uuid() });

const PatchInputSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  scope: ApiKeyScopeSchema.optional(),
});

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { authz, denied } = await authzFromSessionApi();
  if (denied) return denied;
  const parsed = ParamsSchema.safeParse(await params);
  if (!parsed.success) return NextResponse.json({ error: "invalid id" }, { status: 400 });

  return respondFromCommand(
    () => loadApiKeyCommand(authz!, parsed.data.id),
    (row) => (row ? NextResponse.json(row) : new Response(null, { status: 404 })),
  );
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { authz, denied } = await authzFromSessionApi();
  if (denied) return denied;
  const parsed = ParamsSchema.safeParse(await params);
  if (!parsed.success) return NextResponse.json({ error: "invalid id" }, { status: 400 });

  const body = PatchInputSchema.safeParse(await request.json());
  if (!body.success) return validationError(body.error.issues);

  return respondFromCommand(
    async () => {
      if (body.data.name !== undefined) {
        await updateApiKeyCommand(authz!, parsed.data.id, { name: body.data.name });
      }
      if (body.data.scope) {
        await setApiKeyScopeCommand(authz!, parsed.data.id, body.data.scope);
      }
      return loadApiKeyCommand(authz!, parsed.data.id);
    },
    (row) => (row ? NextResponse.json(row) : new Response(null, { status: 404 })),
  );
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { authz, denied } = await authzFromSessionApi();
  if (denied) return denied;
  const parsed = ParamsSchema.safeParse(await params);
  if (!parsed.success) return NextResponse.json({ error: "invalid id" }, { status: 400 });

  return respondFromCommand(
    () => deleteApiKeyCommand(authz!, parsed.data.id),
    (result) =>
      result.found ? new Response(null, { status: 204 }) : new Response(null, { status: 404 }),
  );
}
