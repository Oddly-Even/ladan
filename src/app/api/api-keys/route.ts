/**
 * `/api/api-keys` — admin REST surface for managing api_key rows. Mirrors
 * the operator-facing server actions in `src/app/actions/api-keys.ts` so
 * scripts (integration provisioning, CI) can manage keys without going through
 * the UI.
 *
 *  - `GET`  lists every key with its scope; no cleartext.
 *  - `POST` mints a new key; the response carries `cleartext` exactly once.
 *
 * Both go through the command layer (`authzFromSessionApi` → parse → command),
 * so this surface cannot drift from the UI and the MCP tools on validation,
 * ceiling attenuation, or audit. The command owns `withAudit`.
 */
import { NextResponse } from "next/server";
import { authzFromSessionApi } from "@/lib/auth/authz";
import {
  ApiKeyCreateSchema,
  createApiKeyCommand,
  listApiKeysCommand,
} from "@/lib/commands/api-keys";
import { respondFromCommand, validationError } from "./_respond";

export const dynamic = "force-dynamic";

export async function GET(_request: Request) {
  const { authz, denied } = await authzFromSessionApi();
  if (denied) return denied;
  return respondFromCommand(
    () => listApiKeysCommand(authz!),
    (items) => NextResponse.json({ items }),
  );
}

export async function POST(request: Request) {
  const { authz, denied } = await authzFromSessionApi();
  if (denied) return denied;

  const parsed = ApiKeyCreateSchema.safeParse(await request.json());
  if (!parsed.success) return validationError(parsed.error.issues);

  return respondFromCommand(
    () => createApiKeyCommand(authz!, parsed.data),
    (created) => NextResponse.json(created, { status: 201 }),
  );
}
