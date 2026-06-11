/**
 * `/api/api-keys` — admin REST surface for managing api_key rows. Mirrors
 * the operator-facing server actions in `src/app/actions/api-keys.ts` so
 * scripts (integration provisioning, CI) can manage keys without going through
 * the UI.
 *
 *  - `GET`  lists every key with its scope; no cleartext.
 *  - `POST` mints a new key; the response carries `cleartext` exactly once.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireCanApi } from "@/lib/auth/authz";
import { assertModelOverridesExist, createApiKey, listApiKeys } from "@/lib/auth/api-keys";
import { OPERATOR_GRANT_SURFACES } from "@/lib/auth/surfaces";
import { withAudit } from "@/lib/audit/audited";

export const dynamic = "force-dynamic";

const CreateInputSchema = z
  .object({
    name: z.string().min(1).max(120),
    /** Where the bearer is valid. Omit for ['mcp','rest']. */
    surfaces: z.array(z.enum(OPERATOR_GRANT_SURFACES)).min(1).optional(),
    /** Chat-model override (universal endpoints only). Omit/null ⇒ deployment default. */
    completionModelId: z.string().uuid().nullable().optional(),
    /** Transcription-model override (universal endpoints only). Omit/null ⇒ deployment default. */
    transcriptionModelId: z.string().uuid().nullable().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.surfaces?.includes("provisioning") && v.surfaces.length > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["surfaces"],
        message: "a provisioning grant is exclusive — it cannot carry other surfaces",
      });
    }
  });

export async function GET(_request: Request) {
  const { denied } = await requireCanApi("manage", "ApiKey");
  if (denied) return denied;
  const items = await listApiKeys();
  return NextResponse.json({ items });
}

export async function POST(request: Request) {
  const { denied } = await requireCanApi("manage", "ApiKey");
  if (denied) return denied;

  const parsed = CreateInputSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "validation", issues: parsed.error.issues }, { status: 400 });
  }

  const created = await withAudit(
    {
      action: "admin.api_key.create",
      targetType: "api_key",
      params: {
        name: parsed.data.name,
        surfaces: parsed.data.surfaces ?? ["mcp", "rest"],
      },
    },
    async () => {
      await assertModelOverridesExist(parsed.data);
      return createApiKey({
        name: parsed.data.name,
        surfaces: parsed.data.surfaces,
        completionModelId: parsed.data.completionModelId ?? null,
        transcriptionModelId: parsed.data.transcriptionModelId ?? null,
      });
    },
  );
  return NextResponse.json(created, { status: 201 });
}
