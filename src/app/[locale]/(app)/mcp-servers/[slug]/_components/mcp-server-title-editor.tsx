"use client";

import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { InlineEditableTitle } from "@/components/ui/inline-editable-title";
import { updateMcpServerAction } from "@/app/actions/mcp-servers";

/** Inline-editable endpoint (MCP server) name, rendered as the page-header title. */
export function McpServerTitleEditor({ slug, name }: { slug: string; name: string }) {
  const t = useTranslations("McpServers.detail");
  const tCommon = useTranslations("Common");
  const router = useRouter();

  return (
    <InlineEditableTitle
      value={name}
      editLabel={t("editNameAria")}
      saveLabel={t("saveNameButton")}
      cancelLabel={tCommon("cancel")}
      onSave={async (next) => {
        try {
          await updateMcpServerAction(slug, { name: next });
        } catch (err) {
          toast.error(err instanceof Error ? err.message : t("renameFailed"));
          throw err;
        }
        toast.success(t("nameRenamed"));
        router.refresh();
      }}
    />
  );
}
