"use server";

/**
 * Read-only action backing the Åtkomst master panel's search/filter/load-more.
 * The panel's first page is server-loaded by the api-keys layout; every
 * subsequent fetch (typing in the search box, toggling a facet chip, "Visa
 * fler") goes through here so the persistent panel can refetch without
 * re-rendering the active detail page's RSC tree. Operator-gated on
 * `manage ApiKey`; no mutation, so no audit entry.
 */
import { requireCan } from "@/lib/auth/authz";
import { listApiKeysGroupedPage, type ApiKeyListFilter } from "@/lib/auth/api-keys";
import {
  API_KEY_PANEL_PAGE_SIZE,
  type ApiKeyPanelRow,
} from "@/app/[locale]/(app)/api-keys/_components/api-key-panel-row";
import { toApiKeyPanelRows } from "@/app/[locale]/(app)/api-keys/_components/api-key-panel-rows.server";

export type ApiKeyPanelPage = { rows: ApiKeyPanelRow[]; total: number };

export async function listApiKeysPanelAction(input: {
  query?: string;
  status?: string;
  origins?: string[];
  tagKeys?: string[];
  destination?: string;
  service?: string;
  offset?: number;
  /** Window size — lets a stale-resync refetch replace every loaded page at once. */
  limit?: number;
}): Promise<ApiKeyPanelPage> {
  await requireCan("manage", "ApiKey");

  // Client input is untrusted — clamp paging and drop unknown status values.
  const limit = Math.min(Math.max(Math.floor(input.limit ?? API_KEY_PANEL_PAGE_SIZE), 1), 200);
  const offset = Math.max(0, Math.floor(input.offset ?? 0));
  const filter: ApiKeyListFilter = {
    query: input.query?.trim() || undefined,
    origins: input.origins && input.origins.length > 0 ? input.origins : undefined,
    tagKeys: input.tagKeys && input.tagKeys.length > 0 ? input.tagKeys : undefined,
    status: input.status === "active" || input.status === "revoked" ? input.status : undefined,
    destination: input.destination?.trim() || undefined,
    service: input.service?.trim() || undefined,
  };

  const page = await listApiKeysGroupedPage("group", filter, { offset, limit });
  return { rows: await toApiKeyPanelRows(page.rows), total: page.total };
}
