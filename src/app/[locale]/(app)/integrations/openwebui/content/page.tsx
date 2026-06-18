import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { loadOpenWebUiContentAction } from "@/app/actions/openwebui";
import { listConnections } from "@/lib/openwebui/connection";
import { PageHeader } from "@/components/ui/page-header";
import { ContentEditor } from "../_components/content-editor";
import { ConnectionExtras } from "../_components/connection-extras";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("OpenWebUI.content");
  return { title: t("metaTitle") };
}

export default async function OpenWebUiContentPage() {
  await requireCan("manage", "McpServer");
  const t = await getTranslations("OpenWebUI.content");
  const [{ effective, overrides }, connections] = await Promise.all([
    loadOpenWebUiContentAction(),
    listConnections(),
  ]);

  // Per-connection install state: which set-up connections currently have the
  // curated slash-commands / banner pushed. Only set-up connections (owui_config
  // present) can toggle — a callback key is the precondition.
  const extrasRows = connections
    .filter((c) => c.owuiConfig != null)
    .map((c) => ({
      id: c.id,
      label: c.label,
      prompts: (c.owuiConfig?.providedPromptCommands?.length ?? 0) > 0,
      banner: c.owuiConfig?.bannerId != null,
    }));

  return (
    <div>
      <PageHeader
        backHref="/integrations/openwebui"
        backLabel={t("backLabel")}
        title={t("title")}
        subtitle={t("subtitle")}
      />
      <div className="grid gap-5">
        <ContentEditor effective={effective} overrides={overrides} />
        <ConnectionExtras connections={extrasRows} hasConnections={connections.length > 0} />
      </div>
    </div>
  );
}
