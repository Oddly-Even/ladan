"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Plus, ShieldCheck, Trash2 } from "lucide-react";

import { useRouter } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog, FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { PII_KINDS, type PiiKind } from "@/lib/pii/kinds";
import { addPiiSafeValueAction, removePiiSafeValueAction } from "@/app/actions/compliance";

export type SafeValueRowView = {
  id: string;
  kind: PiiKind;
  value: string;
  comment: string | null;
  createdAt: string;
};

/**
 * The global safe list: vetted identifiers with comment + remove, plus an
 * "add" dialog for values the operator wants to vet before they ever show up
 * in the corpus (mark-safe on register rows covers the ones that already do).
 */
export function SafeValuesCard({
  rows,
  canManage,
}: {
  rows: SafeValueRowView[];
  canManage: boolean;
}) {
  const t = useTranslations("Compliance.safeList");
  const router = useRouter();
  const [addOpen, setAddOpen] = useState(false);
  const [kind, setKind] = useState<PiiKind>("email");
  const [value, setValue] = useState("");
  const [comment, setComment] = useState("");
  const [removeRow, setRemoveRow] = useState<SafeValueRowView | null>(null);
  const [pending, startTransition] = useTransition();

  function onAdd(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      try {
        const res = await addPiiSafeValueAction({
          kind,
          value,
          comment: comment.trim() || undefined,
        });
        toast.success(t("toastAdded", { count: res.affectedDocuments }));
        setAddOpen(false);
        setValue("");
        setComment("");
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastFailed"));
      }
    });
  }

  function onRemove() {
    const row = removeRow;
    if (!row) return;
    startTransition(async () => {
      try {
        const res = await removePiiSafeValueAction(row.id);
        toast.success(t("toastRemoved", { count: res.affectedDocuments }));
        setRemoveRow(null);
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastFailed"));
      }
    });
  }

  const tKinds = useTranslations("Compliance.kinds");

  return (
    <Card className="grid gap-3 p-5">
      <div className="flex flex-wrap items-center gap-2">
        <ShieldCheck className="text-success size-4" strokeWidth={1.75} aria-hidden />
        <span className="text-foreground text-[13px] font-medium">{t("title")}</span>
        <span className="text-muted-foreground text-[12px]">{t("subtitle")}</span>
        {canManage ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="ml-auto"
            onClick={() => setAddOpen(true)}
          >
            <Plus className="size-3.5" />
            {t("add")}
          </Button>
        ) : null}
      </div>

      {rows.length === 0 ? (
        <p className="text-muted-foreground text-[12px]">{t("empty")}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-44">{t("columnKind")}</TableHead>
              <TableHead className="w-[35%]">{t("columnValue")}</TableHead>
              <TableHead>{t("columnComment")}</TableHead>
              <TableHead className="w-32 text-right">{t("columnAdded")}</TableHead>
              {canManage ? <TableHead className="w-12" /> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id} className="hover:bg-surface-2">
                <TableCell>
                  <Badge variant="secondary" className="text-[10px]">
                    {tKinds(row.kind)}
                  </Badge>
                </TableCell>
                <TableCell className="max-w-0 truncate font-mono text-[12px]" title={row.value}>
                  {row.value}
                </TableCell>
                <TableCell className="text-muted-foreground max-w-0 truncate text-[12px]">
                  {row.comment}
                </TableCell>
                <TableCell className="text-muted-foreground text-right font-mono text-[11px]">
                  {row.createdAt}
                </TableCell>
                {canManage ? (
                  <TableCell className="text-right">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("remove")}
                      onClick={() => setRemoveRow(row)}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <FormDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        title={t("addDialog.title")}
        description={t("addDialog.description")}
        onSubmit={onAdd}
        submitLabel={t("addDialog.submit")}
        submitting={pending}
        submitDisabled={value.trim().length === 0}
      >
        <div className="grid gap-1.5">
          <Label className="text-[12px]">{t("addDialog.kindLabel")}</Label>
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
          <Label htmlFor="safe-value" className="text-[12px]">
            {t("addDialog.valueLabel")}
          </Label>
          <Input
            id="safe-value"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={kind === "email" ? "kontakt@example.se" : "19121212-1212"}
            maxLength={320}
            className="font-mono"
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="safe-add-comment" className="text-[12px]">
            {t("addDialog.commentLabel")}
          </Label>
          <Input
            id="safe-add-comment"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder={t("addDialog.commentPlaceholder")}
            maxLength={500}
          />
        </div>
      </FormDialog>

      <ConfirmDialog
        open={!!removeRow}
        onOpenChange={(open) => {
          if (!open) setRemoveRow(null);
        }}
        title={t("removeDialog.title")}
        description={t("removeDialog.description")}
        confirmLabel={t("removeDialog.confirm")}
        onConfirm={onRemove}
        pending={pending}
      >
        <p className="text-muted-foreground truncate font-mono text-[12px]">{removeRow?.value}</p>
      </ConfirmDialog>
    </Card>
  );
}
