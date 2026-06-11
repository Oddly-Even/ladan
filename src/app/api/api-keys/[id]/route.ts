/**
 * `/api/api-keys/[id]` — admin REST for a single key.
 *  - `GET`    returns the key + its scope rows.
 *  - `PATCH`  updates name or scope.
 *  - `DELETE` removes the row.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireCanApi } from "@/lib/auth/authz";
import {
  deleteApiKey,
  loadApiKeyWithScope,
  setApiKeyScope,
  updateApiKey,
  assertModelOverridesExist,
} from "@/lib/auth/api-keys";
import { OPERATOR_GRANT_SURFACES } from "@/lib/auth/surfaces";
import { withAudit } from "@/lib/audit/audited";

export const dynamic = "force-dynamic";

const ParamsSchema = z.object({ id: z.string().uuid() });

const PatchInputSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  scope: z
    .object({
      surfaces: z.array(z.enum(OPERATOR_GRANT_SURFACES)).min(1),
      /** Chat-model override — null clears (deployment default); omit to leave untouched. */
      completionModelId: z.string().uuid().nullable().optional(),
      /** Transcription-model override — null clears; omit to leave untouched. */
      transcriptionModelId: z.string().uuid().nullable().optional(),
    })
    .superRefine((v, ctx) => {
      if (v.surfaces.includes("provisioning") && v.surfaces.length > 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["surfaces"],
          message: "a provisioning grant is exclusive — it cannot carry other surfaces",
        });
      }
    })
    .optional(),
});

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied } = await requireCanApi("manage", "ApiKey");
  if (denied) return denied;
  const parsed = ParamsSchema.safeParse(await params);
  if (!parsed.success) return NextResponse.json({ error: "invalid id" }, { status: 400 });
  const row = await loadApiKeyWithScope(parsed.data.id);
  if (!row) return new Response(null, { status: 404 });
  return NextResponse.json(row);
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied } = await requireCanApi("manage", "ApiKey");
  if (denied) return denied;
  const parsed = ParamsSchema.safeParse(await params);
  if (!parsed.success) return NextResponse.json({ error: "invalid id" }, { status: 400 });

  const body = PatchInputSchema.safeParse(await request.json());
  if (!body.success) {
    return NextResponse.json({ error: "validation", issues: body.error.issues }, { status: 400 });
  }

  const result = await withAudit(
    {
      action: "admin.api_key.update",
      targetType: "api_key",
      targetId: parsed.data.id,
      params: body.data,
    },
    async () => {
      if (body.data.name !== undefined) {
        const updated = await updateApiKey(parsed.data.id, { name: body.data.name });
        if (!updated) return null;
      }
      if (body.data.scope) {
        await assertModelOverridesExist(body.data.scope);
        const updated = await setApiKeyScope(parsed.data.id, {
          surfaces: body.data.scope.surfaces,
          ...(body.data.scope.completionModelId !== undefined
            ? { completionModelId: body.data.scope.completionModelId }
            : {}),
          ...(body.data.scope.transcriptionModelId !== undefined
            ? { transcriptionModelId: body.data.scope.transcriptionModelId }
            : {}),
        });
        if (!updated) return null;
      }
      return loadApiKeyWithScope(parsed.data.id);
    },
  );

  if (!result) return new Response(null, { status: 404 });
  return NextResponse.json(result);
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied } = await requireCanApi("manage", "ApiKey");
  if (denied) return denied;
  const parsed = ParamsSchema.safeParse(await params);
  if (!parsed.success) return NextResponse.json({ error: "invalid id" }, { status: 400 });

  const found = await withAudit(
    {
      action: "admin.api_key.delete",
      targetType: "api_key",
      targetId: parsed.data.id,
      params: { id: parsed.data.id },
    },
    async () => deleteApiKey(parsed.data.id),
  );
  if (!found) return new Response(null, { status: 404 });
  return new Response(null, { status: 204 });
}
