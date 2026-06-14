"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Link2, Link2Off, SlidersHorizontal, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { ConfirmDialog, FormDialog } from "@/components/ui/form-dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  pairOpenWebUiConnectionAction,
  unpairOpenWebUiConnectionAction,
  updateOpenWebUiProvisioningAction,
} from "@/app/actions/openwebui";
import { ExtrasFields } from "./extras-fields";

export type PairableServer = { id: string; name: string; slug: string };

/** Which optional extras a paired connection currently has, for initial manage state. */
export type PairedExtras = {
  prompts: boolean;
  banner: boolean;
};

/**
 * One-click pairing of an OpenWebUI connection: pick which MCP servers to expose
 * and Ladan auto-configures OpenWebUI (callback key + tool servers + bridge),
 * plus optional extras (knowledge slash-commands, a banner). When already paired,
 * shows a status badge, a Manage-extras action that toggles those extras without
 * re-pairing, and an Unpair action.
 */
export function PairConnectionButton({
  connectionId,
  paired,
  pairedCount,
  servers,
  pairedExtras,
  unreachableCount = 0,
}: {
  connectionId: string;
  paired: boolean;
  pairedCount: number;
  servers: PairableServer[];
  pairedExtras?: PairedExtras;
  /** Tool servers OpenWebUI couldn't reach at last pair → drives the warning badge. */
  unreachableCount?: number;
}) {
  const t = useTranslations("OpenWebUI.pair");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [provisionPrompts, setProvisionPrompts] = useState(true);
  const [provisionBanner, setProvisionBanner] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [confirmingUnpair, setConfirmingUnpair] = useState(false);
  const [unpairing, startTransition] = useTransition();

  function toggle(id: string, on: boolean) {
    setSelected((prev) => (on ? [...new Set([...prev, id])] : prev.filter((x) => x !== id)));
  }

  function openPair() {
    setSelected([]);
    setProvisionPrompts(true);
    setProvisionBanner(false);
    setOpen(true);
  }

  function openManage() {
    setProvisionPrompts(pairedExtras?.prompts ?? false);
    setProvisionBanner(pairedExtras?.banner ?? false);
    setManageOpen(true);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await pairOpenWebUiConnectionAction(connectionId, {
        exposedServerIds: selected,
        provisionPrompts,
        provisionBanner,
      });
      // Localized in the UI: the action's `notice` is English for MCP callers.
      const warnings: string[] = [];
      if (res.unreachableToolServers.length > 0) warnings.push(t("unreachableHelp"));
      if (warnings.length > 0) {
        toast.warning(t("toastPairedWarn"), { description: warnings.join(" "), duration: 12_000 });
      } else {
        toast.success(t("toastPaired"), { description: t("notice") });
      }
      setOpen(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  async function onManageSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await updateOpenWebUiProvisioningAction(connectionId, {
        provisionPrompts,
        provisionBanner,
      });
      toast.success(t("toastExtrasSaved"));
      setManageOpen(false);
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
        await unpairOpenWebUiConnectionAction(connectionId);
        toast.success(t("toastUnpaired"));
        setConfirmingUnpair(false);
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastFailed"));
      }
    });
  }

  const extras = (
    <ExtrasFields
      t={t}
      prompts={provisionPrompts}
      onPromptsChange={setProvisionPrompts}
      banner={provisionBanner}
      onBannerChange={setProvisionBanner}
    />
  );

  if (paired) {
    return (
      <div className="flex items-center gap-2">
        <Badge variant="soft" className="gap-1">
          <Link2 className="size-3" />
          {t("pairedBadge", { count: pairedCount })}
        </Badge>
        {unreachableCount > 0 ? (
          <Badge variant="warning" className="gap-1" title={t("unreachableHelp")}>
            <TriangleAlert className="size-3" />
            {t("unreachableBadge", { count: unreachableCount })}
          </Badge>
        ) : null}
        <Button type="button" variant="ghost" size="sm" onClick={openManage}>
          <SlidersHorizontal className="size-4" />
          {t("manageButton")}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmingUnpair(true)}>
          <Link2Off className="size-4" />
          {t("unpairButton")}
        </Button>
        <FormDialog
          open={manageOpen}
          onOpenChange={setManageOpen}
          title={t("manageTitle")}
          description={t("manageDescription")}
          onSubmit={onManageSubmit}
          submitLabel={submitting ? t("saving") : t("saveButton")}
          submitting={submitting}
        >
          {extras}
        </FormDialog>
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
                <Badge variant="soft" className="ml-auto font-mono text-[10px]">
                  /mcp/{s.slug}
                </Badge>
              </label>
            ))}
          </div>
          <p className="text-muted-foreground text-xs">{t("serversHelp")}</p>
        </div>
        {extras}
      </FormDialog>
    </>
  );
}
