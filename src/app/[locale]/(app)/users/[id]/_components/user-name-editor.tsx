"use client";

import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { InlineEditableTitle } from "@/components/ui/inline-editable-title";
import { updateUserProfileAction } from "@/app/actions/users";

/** Inline-editable user display name, rendered as the page-header title. */
export function UserNameEditor({ userId, displayName }: { userId: string; displayName: string }) {
  const t = useTranslations("Users.detail");
  const tCommon = useTranslations("Common");
  const router = useRouter();

  return (
    <InlineEditableTitle
      value={displayName}
      editLabel={t("editNameAria")}
      saveLabel={t("saveNameButton")}
      cancelLabel={tCommon("cancel")}
      onSave={async (next) => {
        try {
          await updateUserProfileAction(userId, { displayName: next });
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
