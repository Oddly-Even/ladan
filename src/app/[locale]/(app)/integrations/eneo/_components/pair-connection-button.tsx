"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Link2, Link2Off } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { ConfirmDialog, FormDialog } from "@/components/ui/form-dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { pairEneoConnectionAction, unpairEneoConnectionAction } from "@/app/actions/eneo";

export type PairableServer = {
  id: string;
  name: string;
  slug: string;
  /** The deployment control-plane (management) server — labelled distinctly. */
  isManagement: boolean;
};

/**
 * Pair an Eneo connection: pick which Ladan MCP servers to register in Eneo as
 * native MCP tool servers (Ladan mints a scoped callback key, registers each
 * server, and syncs + approves its tools). When already paired, shows a status
 * badge and an Unpair action. Register-only — the operator attaches the
 * registered servers to their Eneo assistants in Eneo.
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
  const t = useTranslations("Eneo.pair");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [confirmingUnpair, setConfirmingUnpair] = useState(false);
  const [unpairing, startTransition] = useTransition();

  function toggle(id: string, on: boolean) {
    setSelected((prev) => (on ? [...new Set([...prev, id])] : prev.filter((x) => x !== id)));
  }

  function openPair() {
    setSelected([]);
    setOpen(true);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await pairEneoConnectionAction(connectionId, { exposedServerIds: selected });
      toast.success(t("toastPaired"), { description: t("notice") });
      setOpen(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  function onUnpair() {
    startTransition(async () => {
      try {
        await unpairEneoConnectionAction(connectionId);
        toast.success(t("toastUnpaired"));
        setConfirmingUnpair(false);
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
        <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmingUnpair(true)}>
          <Link2Off className="size-4" />
          {t("unpairButton")}
        </Button>
        <ConfirmDialog
          open={confirmingUnpair}
          onOpenChange={setConfirmingUnpair}
          title={t("unpairTitle")}
          description={t("unpairConfirm")}
          confirmLabel={t("unpairButton")}
          onConfirm={onUnpair}
          pending={unpairing}
          destructive
        />
      </div>
    );
  }

  return (
    <>
      <Button size="sm" variant="outline" onClick={openPair} disabled={servers.length === 0}>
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
                {s.isManagement ? (
                  <Badge variant="outline" className="text-[10px]">
                    {t("controlPlaneBadge")}
                  </Badge>
                ) : null}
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
