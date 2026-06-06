"use client";

import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { InlineEditableTitle } from "@/components/ui/inline-editable-title";
import { updateApiKeyAction } from "@/app/actions/api-keys";

/** Inline-editable api-key name, rendered as the page-header title. */
export function ApiKeyNameEditor({ apiKeyId, name }: { apiKeyId: string; name: string }) {
  const t = useTranslations("ApiKeys.detail");
  const tToast = useTranslations("ApiKeys.toast");
  const tErr = useTranslations("ApiKeys.errors");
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
          await updateApiKeyAction(apiKeyId, { name: next });
        } catch (err) {
          toast.error(err instanceof Error ? err.message : tErr("updateFailed"));
          throw err;
        }
        toast.success(tToast("renamed"));
        router.refresh();
      }}
    />
  );
}
