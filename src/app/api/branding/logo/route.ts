/**
 * `GET /api/branding/logo` — stream the deployment's instance logo.
 *
 * Public + unauthenticated: resident-facing chat surfaces render it without an
 * operator cookie, and it carries no secrets (a single shared brand image set on
 * the /settings Märke section). 404 when no logo is set. The bytes live in
 * object storage; the `instance_settings` singleton holds the key + MIME.
 */
import { Readable } from "node:stream";
import { loadInstanceSettingsRow } from "@/lib/instance-settings/store";
import { s3Storage } from "@/lib/files/storage";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const row = await loadInstanceSettingsRow();
  if (!row.logoObjectKey) {
    return new Response("no logo set", { status: 404 });
  }

  let stream: Readable;
  try {
    stream = await s3Storage().get(row.logoObjectKey);
  } catch (err) {
    logger.error({ err, key: row.logoObjectKey }, "instance logo: s3 get failed");
    return new Response("storage read failed", { status: 502 });
  }

  return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
    status: 200,
    headers: {
      "Content-Type": row.logoMime ?? "application/octet-stream",
      // Short cache with revalidation — the logo changes rarely but should
      // update reasonably soon after an operator uploads a new one.
      "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
    },
  });
}
