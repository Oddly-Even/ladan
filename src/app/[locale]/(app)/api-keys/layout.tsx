import { requireCan } from "@/lib/auth/authz";
import {
  listApiKeyOrigins,
  listApiKeysGroupedPage,
  listApiKeyTagOptions,
  listGrantDestinationTypes,
} from "@/lib/auth/api-keys";
import { listCollectionIdsWithTabularFiles, listCollections } from "@/lib/providers/collections";
import { ApiKeysPanel } from "./_components/api-keys-panel";
import { API_KEY_PANEL_PAGE_SIZE } from "./_components/api-key-panel-row";
import { toApiKeyPanelRows } from "./_components/api-key-panel-rows.server";
import { DetailPane } from "./_components/detail-pane";

/**
 * Master–detail shell for the Åtkomst section: the persistent 292px list panel
 * beside whichever detail the child segment renders (`page.tsx` placeholder or
 * `[id]/page.tsx`). `data-fullbleed` drops the app layout's max-width + padding
 * so the two panes fill the inset below the h-12 topbar and scroll
 * independently. Layouts get no searchParams, so this loads the unfiltered
 * first page; the client panel refetches for deep-linked filters.
 */
export default async function ApiKeysLayout({ children }: { children: React.ReactNode }) {
  await requireCan("manage", "ApiKey");

  const [firstPage, origins, tagOptions, collections, tabularCollectionIds, destinationTypes] =
    await Promise.all([
      listApiKeysGroupedPage("group", {}, { offset: 0, limit: API_KEY_PANEL_PAGE_SIZE }),
      listApiKeyOrigins(),
      listApiKeyTagOptions(),
      listCollections(),
      listCollectionIdsWithTabularFiles(),
      listGrantDestinationTypes(),
    ]);

  // Options for the "Ny åtkomst" wizard in the panel header.
  const collectionOptions = collections.map((c) => ({
    id: c.id,
    slug: c.slug,
    name: c.name,
    hasTabularFiles: tabularCollectionIds.has(c.id),
  }));

  // Zero grants (revoked included) ⇒ there is nothing to master–detail: skip
  // the list panel and let the index route's first-delivery explainer fill the
  // inset. Any create navigates server-side, so the panel returns with row one.
  if (firstPage.total === 0) {
    return (
      <div data-fullbleed className="flex h-[calc(100svh-3rem)] min-h-0 w-full">
        <DetailPane>{children}</DetailPane>
      </div>
    );
  }

  return (
    <div data-fullbleed className="flex h-[calc(100svh-3rem)] min-h-0 w-full">
      <ApiKeysPanel
        initialRows={await toApiKeyPanelRows(firstPage.rows)}
        initialTotal={firstPage.total}
        origins={origins}
        tagOptions={tagOptions}
        collections={collectionOptions}
        destinationTypes={destinationTypes}
      />
      <DetailPane>{children}</DetailPane>
    </div>
  );
}
