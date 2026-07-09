import type { Metadata } from "next";
import { KeyRound } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { countApiKeys } from "@/lib/auth/api-keys";
import { listCollectionIdsWithTabularFiles, listCollections } from "@/lib/providers/collections";
import { listUndeliveredCollections } from "@/lib/chain/delivery-status";
import { EmptyState } from "@/components/ui/empty-state";
import { ApiKeysEmptyView } from "./_components/api-keys-empty-view";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("ApiKeys.page");
  return { title: t("metaTitle") };
}

/**
 * The Åtkomst index route. With zero grants the layout skips the master panel
 * and this route renders the first-delivery explainer (what a delivery is +
 * the one delivery dialog + the spaces waiting for one). Otherwise nothing is
 * selected in the panel, so the detail pane shows a pick-one placeholder. All
 * list data lives in the layout + panel; RBAC is enforced there.
 */
export default async function ApiKeysIndexPage() {
  const total = await countApiKeys();
  if (total === 0) {
    const [collections, tabularCollectionIds, pending] = await Promise.all([
      listCollections(),
      listCollectionIdsWithTabularFiles(),
      listUndeliveredCollections(),
    ]);
    return (
      <ApiKeysEmptyView
        collections={collections.map((c) => ({
          id: c.id,
          slug: c.slug,
          name: c.name,
          hasTabularFiles: tabularCollectionIds.has(c.id),
        }))}
        pending={pending}
      />
    );
  }

  const t = await getTranslations("ApiKeys.panel");
  return (
    <div className="flex flex-1 items-center justify-center">
      <EmptyState
        icon={<KeyRound className="size-5" strokeWidth={1.5} />}
        title={t("placeholderTitle")}
        description={t("placeholderBody")}
      />
    </div>
  );
}
