/**
 * Shared bearer authorization for push data-source REST endpoints
 * (`/api/sources/{id}/documents*`). A caller needs a grant with the `rest`
 * surface that is in scope for the target data source (no
 * `api_key_data_source` rows ⇒ every source; rows ⇒ exactly those).
 */
import {
  apiKeyHasAccessToDataSource,
  resolveApiKey,
  type ResolvedApiKey,
} from "@/lib/auth/api-keys";

export async function authorizeSourceBearer(
  request: Request,
  dataSourceId: string,
): Promise<ResolvedApiKey | null> {
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return null;
  const resolved = await resolveApiKey(header.slice("Bearer ".length).trim());
  if (!resolved?.surfaces.includes("rest")) return null;
  if (!(await apiKeyHasAccessToDataSource(resolved.apiKeyId, dataSourceId))) return null;
  return resolved;
}
