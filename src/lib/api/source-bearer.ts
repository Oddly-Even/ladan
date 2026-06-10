/**
 * Shared bearer authorization for push data-source REST endpoints
 * (`/api/sources/{id}/documents*`). A caller needs a grant whose surfaces
 * include `rest` that is in scope for the target data source (no
 * `api_key_data_source` rows ⇒ every source; rows ⇒ exactly those) AND — for
 * the mutating routes — the `ingest` capability in its ceiling (`null`
 * ceiling = unscoped key = all implicit capabilities). The read-only status
 * route passes `mutating: false` so a monitoring key without `ingest` can
 * still poll.
 */
import {
  apiKeyHasAccessToDataSource,
  resolveApiKey,
  resolveApiKeyCeiling,
  type ResolvedApiKey,
} from "@/lib/auth/api-keys";

export type SourceBearerResult =
  | { ok: true; key: ResolvedApiKey }
  | { ok: false; status: 401 | 403; error: string };

export async function authorizeSourceBearer(
  request: Request,
  dataSourceId: string,
  opts: { mutating: boolean } = { mutating: true },
): Promise<SourceBearerResult> {
  const unauthorized: SourceBearerResult = {
    ok: false,
    status: 401,
    error: "missing, invalid, or out-of-scope bearer",
  };
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return unauthorized;
  const resolved = await resolveApiKey(header.slice("Bearer ".length).trim());
  if (!resolved?.surfaces.includes("rest")) return unauthorized;
  if (!(await apiKeyHasAccessToDataSource(resolved.apiKeyId, dataSourceId))) return unauthorized;
  if (opts.mutating) {
    const ceiling = await resolveApiKeyCeiling(resolved.apiKeyId);
    if (ceiling.capabilities !== null && !ceiling.capabilities.includes("ingest")) {
      return {
        ok: false,
        status: 403,
        error: "api key lacks the 'ingest' capability required to write documents",
      };
    }
  }
  return { ok: true, key: resolved };
}
