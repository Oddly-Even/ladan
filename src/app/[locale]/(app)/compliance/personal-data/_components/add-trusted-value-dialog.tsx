"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Plus } from "lucide-react";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PII_KINDS, type PiiKind } from "@/lib/pii/kinds";
import { addPiiSafeValueAction } from "@/app/actions/compliance";

/**
 * The header action: vet a value the operator already knows is safe, before it
 * ever flags. One step — the safe list is reversible (Återställ) so no comment
 * or confirm gate. Mirrors the per-row "Markera som betrodd" action.
 */
export function AddTrustedValueDialog() {
  const t = useTranslations("Compliance.addTrusted");
  const tKinds = useTranslations("Compliance.kinds");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<PiiKind>("email");
  const [value, setValue] = useState("");
  const [pending, startTransition] = useTransition();

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      try {
        const res = await addPiiSafeValueAction({ kind, value });
        toast.success(t("toastAdded", { count: res.affectedDocuments }));
        setOpen(false);
        setValue("");
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastFailed"));
      }
    });
  }

  return (
    <>
      <Button type="button" onClick={() => setOpen(true)}>
        <Plus className="size-4" aria-hidden />
        {t("button")}
      </Button>

      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title={t("dialogTitle")}
        description={t("dialogDescription")}
        onSubmit={onSubmit}
        submitLabel={t("button")}
        submitting={pending}
        submitDisabled={value.trim().length === 0}
      >
        <div className="grid gap-1.5">
          <Label className="text-[12px]">{t("kindLabel")}</Label>
          <Select value={kind} onValueChange={(v) => setKind(v as PiiKind)}>
            <SelectTrigger>
              <SelectValue>{(v: unknown) => tKinds(v as PiiKind)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {PII_KINDS.map((k) => (
                <SelectItem key={k} value={k}>
                  {tKinds(k)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="trusted-value" className="text-[12px]">
            {t("valueLabel")}
          </Label>
          <Input
            id="trusted-value"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={kind === "email" ? "registrator@myndighet.se" : "19121212-1212"}
            maxLength={320}
            className="font-mono"
          />
          <p className="text-muted-foreground text-[12px]">{t("valueHint")}</p>
        </div>
      </FormDialog>
    </>
  );
}
