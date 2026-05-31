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
import { createApiKey, listApiKeys } from "@/lib/auth/api-keys";
import { withAudit } from "@/lib/audit/audited";

export const dynamic = "force-dynamic";

const CreateInputSchema = z.discriminatedUnion("scopeKind", [
  z.object({
    name: z.string().min(1).max(120),
    scopeKind: z.literal("all"),
    apiAccess: z.boolean(),
  }),
  z.object({
    name: z.string().min(1).max(120),
    scopeKind: z.literal("restricted"),
    mcpServerIds: z.array(z.string().uuid()).min(1),
    apiAccess: z.boolean(),
  }),
]);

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
        scopeKind: parsed.data.scopeKind,
        apiAccess: parsed.data.apiAccess,
        ...(parsed.data.scopeKind === "restricted"
          ? { mcpServerIds: parsed.data.mcpServerIds }
          : {}),
      },
    },
    async () =>
      createApiKey(
        parsed.data.scopeKind === "restricted"
          ? {
              name: parsed.data.name,
              scopeKind: "restricted",
              mcpServerIds: parsed.data.mcpServerIds,
              apiAccess: parsed.data.apiAccess,
            }
          : { name: parsed.data.name, scopeKind: "all", apiAccess: parsed.data.apiAccess },
      ),
  );
  return NextResponse.json(created, { status: 201 });
}
