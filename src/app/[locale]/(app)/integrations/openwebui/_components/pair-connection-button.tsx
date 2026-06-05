"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Link2, Link2Off } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { FormDialog } from "@/components/ui/form-dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  pairOpenWebUiConnectionAction,
  unpairOpenWebUiConnectionAction,
} from "@/app/actions/openwebui";

export type PairableServer = { id: string; name: string; slug: string };

/**
 * One-click pairing of an OpenWebUI connection: pick which MCP servers to expose
 * and Ladan auto-configures OpenWebUI (callback key + tool servers + bridge).
 * When already paired, shows a status badge + an Unpair action. Mirrors the
 * connect/delete button patterns on this page.
 */
export function PairConnectionButton({
  connectionId,
  paired,
  pairedCount,
  servers,
}: {
  connectionId: string;
  paired: boolean;
  pairedCount: number;
  servers: PairableServer[];
}) {
  const t = useTranslations("OpenWebUI.pair");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [, startTransition] = useTransition();

  function toggle(id: string, on: boolean) {
    setSelected((prev) => (on ? [...new Set([...prev, id])] : prev.filter((x) => x !== id)));
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await pairOpenWebUiConnectionAction(connectionId, selected);
      toast.success(t("toastPaired"), { description: res.notice });
      setOpen(false);
      setSelected([]);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  function onUnpair() {
    if (!confirm(t("unpairConfirm"))) return;
    startTransition(async () => {
      try {
        await unpairOpenWebUiConnectionAction(connectionId);
        toast.success(t("toastUnpaired"));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastFailed"));
      }
    });
  }

  if (paired) {
    return (
      <div className="flex items-center gap-2">
        <Badge variant="soft" className="gap-1">
          <Link2 className="size-3" />
          {t("pairedBadge", { count: pairedCount })}
        </Badge>
        <Button type="button" variant="ghost" size="sm" onClick={onUnpair}>
          <Link2Off className="size-4" />
          {t("unpairButton")}
        </Button>
      </div>
    );
  }

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        onClick={() => setOpen(true)}
        disabled={servers.length === 0}
      >
        <Link2 className="size-4" />
        {t("button")}
      </Button>
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title={t("title")}
        description={t("description")}
        onSubmit={onSubmit}
        submitLabel={submitting ? t("pairing") : t("pairButton")}
        submitting={submitting}
        submitDisabled={selected.length === 0}
      >
        <div className="grid gap-2">
          <Label>{t("serversLabel")}</Label>
          <div className="grid gap-1.5">
            {servers.map((s) => (
              <label
                key={s.id}
                className="border-border hover:bg-surface-sunken flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-[13px]"
              >
                <Checkbox
                  checked={selected.includes(s.id)}
                  onCheckedChange={(checked) => toggle(s.id, checked === true)}
                />
                <span className="font-medium">{s.name}</span>
                <Badge variant="soft" className="ml-auto font-mono text-[10px]">
                  /mcp/{s.slug}
                </Badge>
              </label>
            ))}
          </div>
          <p className="text-muted-foreground text-xs">{t("serversHelp")}</p>
        </div>
      </FormDialog>
    </>
  );
}
