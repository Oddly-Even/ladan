import type { Metadata } from "next";
import { KeyRound } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { EmptyState } from "@/components/ui/empty-state";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("ApiKeys.page");
  return { title: t("metaTitle") };
}

/**
 * The Åtkomst index route: nothing selected in the master panel (which the
 * layout renders), so the detail pane shows a pick-one placeholder. All list
 * data lives in the layout + panel; RBAC is enforced there.
 */
export default async function ApiKeysIndexPage() {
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
