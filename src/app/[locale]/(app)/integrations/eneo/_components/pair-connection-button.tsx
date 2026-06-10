"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Link2, Link2Off, SlidersHorizontal } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { ConfirmDialog, FormDialog } from "@/components/ui/form-dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { pairEneoConnectionAction, unpairEneoConnectionAction } from "@/app/actions/eneo";

export type PairableServer = {
  id: string;
  name: string;
  slug: string;
  /** Default name registered in Eneo (e.g. "Ladan · Management") — seeds the name field. */
  defaultName: string;
  /** The deployment control-plane (management) server — labelled distinctly. */
  isManagement: boolean;
  /** Carries session-scoped file tools, which a released Eneo can't drive yet. */
  hasFileWorkbenchTools: boolean;
};

/** A currently-registered server, to pre-fill the Manage dialog. */
export type ExposedServer = { serverId: string; name: string };

/**
 * Pair an Eneo connection: pick which Ladan MCP servers to register in Eneo as
 * native MCP tool servers, each with an editable **Name in Eneo** (defaults to
 * the branded name). Ladan mints a scoped callback key, registers each server,
 * and syncs + approves its tools. When already paired, the same dialog is reused
 * as **Manage** — pre-checked + pre-named from the current registration — to
 * change which servers are exposed, rename them, and re-push (converge) their
 * settings; plus an Unpair action. Register-only: the operator attaches the
 * registered servers to their Eneo assistants in Eneo.
 */
export function PairConnectionButton({
  connectionId,
  paired,
  pairedCount,
  servers,
  exposed,
}: {
  connectionId: string;
  paired: boolean;
  pairedCount: number;
  servers: PairableServer[];
  /** Servers currently registered in Eneo (with their names) — pre-fills Manage. */
  exposed: ExposedServer[];
}) {
  const t = useTranslations("Eneo.pair");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  // serverId → chosen Eneo name. Presence = checked; value = the (editable) name.
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [confirmingUnpair, setConfirmingUnpair] = useState(false);
  const [unpairing, startTransition] = useTransition();

  const defaultNameById = new Map(servers.map((s) => [s.id, s.defaultName]));

  function setChecked(server: PairableServer, on: boolean) {
    setSelected((prev) => {
      const next = { ...prev };
      if (on) next[server.id] = prev[server.id] ?? server.defaultName;
      else delete next[server.id];
      return next;
    });
  }

  function setName(serverId: string, name: string) {
    setSelected((prev) => ({ ...prev, [serverId]: name }));
  }

  // Fresh pair starts empty; Manage starts from the current registration.
  function openDialog() {
    setSelected(paired ? Object.fromEntries(exposed.map((e) => [e.serverId, e.name])) : {});
    setOpen(true);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      // Omit `name` when blank or unchanged from the default, so the default
      // stays dynamic (re-brands if the underlying server is renamed).
      const payload = Object.entries(selected).map(([serverId, name]) => {
        const trimmed = name.trim();
        return trimmed && trimmed !== defaultNameById.get(serverId)
          ? { serverId, name: trimmed }
          : { serverId };
      });
      await pairEneoConnectionAction(connectionId, { servers: payload });
      toast.success(paired ? t("toastUpdated") : t("toastPaired"), { description: t("notice") });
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

  return (
    <div className="flex items-center gap-2">
      {paired ? (
        <>
          <Badge variant="soft" className="gap-1">
            <Link2 className="size-3" />
            {t("pairedBadge", { count: pairedCount })}
          </Badge>
          <Button type="button" variant="ghost" size="sm" onClick={openDialog}>
            <SlidersHorizontal className="size-4" />
            {t("manageButton")}
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmingUnpair(true)}>
            <Link2Off className="size-4" />
            {t("unpairButton")}
          </Button>
        </>
      ) : (
        <Button size="sm" variant="outline" onClick={openDialog} disabled={servers.length === 0}>
          <Link2 className="size-4" />
          {t("button")}
        </Button>
      )}

      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title={paired ? t("manageTitle") : t("title")}
        description={paired ? t("manageDescription") : t("description")}
        onSubmit={onSubmit}
        submitLabel={
          submitting
            ? paired
              ? t("updating")
              : t("pairing")
            : paired
              ? t("updateButton")
              : t("pairButton")
        }
        submitting={submitting}
        submitDisabled={Object.keys(selected).length === 0}
      >
        <div className="grid gap-2">
          <Label>{t("serversLabel")}</Label>
          <div className="grid gap-1.5">
            {servers.map((s) => {
              const checked = s.id in selected;
              return (
                <div
                  key={s.id}
                  className="border-border hover:border-input has-[:checked]:border-brand/60 grid gap-2 rounded-lg border px-3 py-2 transition-colors"
                >
                  <label className="flex cursor-pointer items-center gap-2.5 text-[13px]">
                    <Checkbox
                      checked={checked}
                      onCheckedChange={(c) => setChecked(s, c === true)}
                    />
                    <span className="font-medium">{s.name}</span>
                    {s.isManagement ? (
                      <Badge variant="outline" className="text-[10px]">
                        {t("controlPlaneBadge")}
                      </Badge>
                    ) : null}
                    {s.hasFileWorkbenchTools ? (
                      <Badge variant="warning" className="text-[10px]">
                        {t("fileToolsBadge")}
                      </Badge>
                    ) : null}
                    <Badge variant="soft" className="ml-auto font-mono text-[10px]">
                      /mcp/{s.slug}
                    </Badge>
                  </label>
                  {checked && s.hasFileWorkbenchTools ? (
                    <p className="text-warning pl-7 text-[11px] leading-snug">
                      {t("fileToolsWarning")}
                    </p>
                  ) : null}
                  {checked ? (
                    <div className="grid gap-1 pl-7">
                      <Label
                        htmlFor={`eneo-name-${s.id}`}
                        className="text-muted-foreground text-[11px]"
                      >
                        {t("serverNameLabel")}
                      </Label>
                      <Input
                        id={`eneo-name-${s.id}`}
                        value={selected[s.id] ?? ""}
                        placeholder={t("serverNamePlaceholder", { default: s.defaultName })}
                        onChange={(e) => setName(s.id, e.target.value)}
                        className="bg-background"
                      />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
          <p className="text-muted-foreground text-xs">{t("serversHelp")}</p>
        </div>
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
