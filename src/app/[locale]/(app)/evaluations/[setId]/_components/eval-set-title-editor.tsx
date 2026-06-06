"use client";

import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { InlineEditableTitle } from "@/components/ui/inline-editable-title";
import { updateEvalSetAction } from "@/app/actions/evaluations";

/** Inline-editable eval-set name, rendered as the page-header title. */
export function EvalSetTitleEditor({ setId, name }: { setId: string; name: string }) {
  const t = useTranslations("Evaluations.detail");
  const tCommon = useTranslations("Common");
  const router = useRouter();

  return (
    <InlineEditableTitle
      value={name}
      maxLength={200}
      editLabel={t("editNameAria")}
      saveLabel={t("saveNameButton")}
      cancelLabel={tCommon("cancel")}
      onSave={async (next) => {
        try {
          await updateEvalSetAction(setId, { name: next });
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
