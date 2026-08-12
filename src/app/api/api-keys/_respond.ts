/**
 * Shared response mapping for the `/api/api-keys` handlers.
 *
 * These routes are thin REST adapters over `src/lib/commands/api-keys.ts` — the
 * same commands the operator UI and the management MCP tools call — so they
 * inherit the ownership guards, the caller-ceiling attenuation, and the audit
 * rows instead of restating them. What the adapter still owns is the mapping
 * from a command's thrown error to an HTTP status:
 *
 *   - `AuthzError` ⇒ 403, the status `requireCanApi` returned when the gate
 *     lived in the handler.
 *   - `ServiceCommandError` ⇒ 409 with its stable `code`, so a script can branch
 *     on `GRANT_SERVICE_OWNED` without parsing prose.
 *   - the addressed grant is missing ⇒ 404, matching the shape these routes
 *     returned before.
 *   - a referenced collection is missing ⇒ 400: the body is wrong, not the URL.
 *   - anything else ⇒ rethrow; an unexpected failure is not a client error.
 */
import { NextResponse } from "next/server";
import { AuthzError } from "@/lib/auth/authz-context";
import { ServiceCommandError } from "@/lib/services/errors";

/**
 * The commands signal a missing row by throwing `api_key <id> not found` (some
 * add "or already revoked"). Match the prefix rather than a bare "not found",
 * so a missing *collection* referenced in the body is not reported as a missing
 * grant.
 */
function isGrantNotFound(error: unknown): error is Error {
  return error instanceof Error && /^api_key .+ not found/i.test(error.message);
}

/** `assertCollectionsExist` — a bad id in the request body, not a bad URL. */
function isUnknownCollection(error: unknown): error is Error {
  return error instanceof Error && /^collection\(s\) not found:/i.test(error.message);
}

/**
 * Run a command and translate its failures. `toResponse` shapes the success
 * body; every handler here maps its own 404 for a `null` read result.
 */
export async function respondFromCommand<T>(
  run: () => Promise<T>,
  toResponse: (value: T) => Response,
): Promise<Response> {
  try {
    return toResponse(await run());
  } catch (error) {
    if (error instanceof AuthzError) {
      return NextResponse.json({ error: "forbidden" }, { status: 403 });
    }
    if (error instanceof ServiceCommandError) {
      return NextResponse.json(
        { error: error.code, message: error.message, metadata: error.metadata },
        { status: 409 },
      );
    }
    if (isUnknownCollection(error)) {
      return NextResponse.json({ error: "validation", message: error.message }, { status: 400 });
    }
    if (isGrantNotFound(error)) return new Response(null, { status: 404 });
    throw error;
  }
}

/** 400 body for a Zod parse failure, shared by every handler here. */
export function validationError(issues: unknown) {
  return NextResponse.json({ error: "validation", issues }, { status: 400 });
}
