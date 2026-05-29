"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { updateCollectionAction } from "@/app/actions/collections";

type Props = {
  slug: string;
  initialName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export function EditCollectionDialog({ slug, initialName, open, onOpenChange }: Props) {
  const router = useRouter();
  const t = useTranslations("Collections.editDialog");
  const tCommon = useTranslations("Common");
  const [name, setName] = useState(initialName);
  const [submitting, setSubmitting] = useState(false);

  function close() {
    onOpenChange(false);
    setTimeout(() => setName(initialName), 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (name === initialName) {
      toast.info(t("toastNothingChanged"));
      close();
      return;
    }
    setSubmitting(true);
    try {
      await updateCollectionAction(slug, { name });
      toast.success(t("toastUpdated"));
      router.refresh();
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastUpdateFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => (o ? onOpenChange(o) : close())}
      title={t("title")}
      description={t.rich("description", { slug, code: (chunks) => <code>{chunks}</code> })}
      onSubmit={onSubmit}
      submitLabel={submitting ? tCommon("saving") : tCommon("save")}
      submitting={submitting}
      submitDisabled={!name}
    >
      <div className="grid gap-2">
        <Label htmlFor="name">{t("nameLabel")}</Label>
        <Input id="name" required value={name} onChange={(e) => setName(e.target.value)} />
      </div>
    </FormDialog>
  );
}
