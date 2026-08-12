"use client";

import { useRef, useState } from "react";
import { AlertTriangle, PackagePlus, ShieldCheck, Upload } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  installBundleAction,
  previewBundleAction,
  stageBundleUpdateAction,
} from "@/app/actions/bundles";
import type { BundlePlan } from "@/lib/bundles/apply";

/**
 * Import a `.ladanbundle`: pick the file, see what it would do, tick the groups
 * to apply, install.
 *
 * Two things the dialog is careful about, because both are trust decisions the
 * operator has to make consciously:
 *
 *  - an unverified signature is never a quiet warning: installing anyway needs
 *    an explicit tick, and the bundle stays marked unverified afterwards;
 *  - an unticked group is not "skipped for now" — the copy says it is recorded
 *    as declined, so later versions of the bundle won't slip its members in.
 *
 * When the bundle is already installed at an older version, the same file
 * becomes an UPDATE: it is staged for review rather than applied, because
 * content changes answers.
 */
export function ImportBundleDialog({ label }: { label: string }) {
  const t = useTranslations("Bundles");
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [archiveBase64, setArchiveBase64] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [plan, setPlan] = useState<BundlePlan | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [acknowledge, setAcknowledge] = useState(false);

  function reset() {
    setArchiveBase64(null);
    setFileName(null);
    setPlan(null);
    setSelected(new Set());
    setAcknowledge(false);
    if (inputRef.current) inputRef.current.value = "";
  }

  async function onPick(file: File) {
    setBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      const base64 = btoa(binary);
      const next = await previewBundleAction({ archiveBase64: base64 });
      setArchiveBase64(base64);
      setFileName(file.name);
      setPlan(next);
      setSelected(new Set(next.groups.filter((g) => g.selectedByDefault).map((g) => g.key)));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("import.readFailed"));
      reset();
    } finally {
      setBusy(false);
    }
  }

  const isUpdate = Boolean(
    plan?.existing && plan.existing.installedVersion !== plan.manifest.version,
  );
  const verified = plan?.signature.ok === true;

  async function onSubmit() {
    if (!archiveBase64 || !plan) return;
    setBusy(true);
    try {
      if (isUpdate) {
        const staged = await stageBundleUpdateAction({ archiveBase64 });
        toast.success(
          t("import.staged", { clean: staged.cleanUpdates, conflicts: staged.conflicts }),
        );
      } else {
        const result = await installBundleAction({
          archiveBase64,
          selectedGroups: [...selected],
          acknowledgeUnverified: acknowledge,
        });
        toast.success(t("import.installed", { applied: result.applied }));
        for (const skipped of result.skipped) {
          toast.warning(`${skipped.key}: ${skipped.reason}`);
        }
      }
      setOpen(false);
      reset();
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("import.failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button
        onClick={() => {
          reset();
          setOpen(true);
        }}
      >
        <PackagePlus className="size-4" aria-hidden />
        {label}
      </Button>

      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) reset();
        }}
      >
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("import.title")}</DialogTitle>
            <DialogDescription>{t("import.description")}</DialogDescription>
          </DialogHeader>

          <div className="grid max-h-[60vh] gap-5 overflow-y-auto">
            <div className="flex items-center gap-3">
              <input
                ref={inputRef}
                type="file"
                accept=".ladanbundle,.zip"
                className="sr-only"
                id="bundle-file"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void onPick(file);
                }}
              />
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => inputRef.current?.click()}
              >
                <Upload className="size-4" aria-hidden />
                {t("import.chooseFile")}
              </Button>
              <span className="text-muted-foreground truncate text-[13px]">
                {fileName ?? t("import.noFile")}
              </span>
            </div>

            {plan ? (
              <>
                <div className="border-border-soft bg-surface-2 grid gap-1 rounded-lg border px-4 py-3">
                  <div className="flex items-center gap-2">
                    <span className="text-foreground text-[15px] font-semibold tracking-[-0.01em]">
                      {plan.manifest.name}
                    </span>
                    <Badge variant="outline" className="font-mono text-[11px]">
                      {plan.manifest.version}
                    </Badge>
                  </div>
                  <p className="text-fg-2 text-[13px]">{plan.manifest.description}</p>
                  <p className="text-muted-foreground text-xs">
                    {plan.manifest.id} · {plan.manifest.publisher.name}
                  </p>
                </div>

                {plan.incompatible ? (
                  <Callout
                    variant="danger"
                    icon={<AlertTriangle className="size-4" aria-hidden />}
                    title={t("import.incompatibleTitle")}
                  >
                    {plan.incompatible}
                  </Callout>
                ) : null}

                {verified ? (
                  <Callout
                    icon={<ShieldCheck className="size-4" aria-hidden />}
                    title={t("import.verifiedTitle")}
                  >
                    {t("import.verifiedBody", { publisher: plan.manifest.publisher.name })}
                  </Callout>
                ) : (
                  <Callout
                    variant="warning"
                    icon={<AlertTriangle className="size-4" aria-hidden />}
                    title={t("import.unverifiedTitle")}
                  >
                    <p>
                      {t(
                        `import.signature.${plan.signature.ok ? "verified" : plan.signature.reason}`,
                      )}
                    </p>
                    {!isUpdate ? (
                      <label className="text-fg-2 mt-2 flex cursor-pointer items-center gap-2 text-[13px]">
                        <Checkbox
                          checked={acknowledge}
                          onCheckedChange={(c) => setAcknowledge(c === true)}
                        />
                        {t("import.acknowledge")}
                      </label>
                    ) : (
                      <p className="mt-2">{t("import.updateNeedsSignature")}</p>
                    )}
                  </Callout>
                )}

                {plan.unsupportedKinds.length > 0 ? (
                  <Callout variant="warning" title={t("import.unsupportedTitle")}>
                    {t("import.unsupportedBody", { kinds: plan.unsupportedKinds.join(", ") })}
                  </Callout>
                ) : null}

                {isUpdate ? (
                  <Callout title={t("import.updateTitle")}>
                    {t("import.updateBody", {
                      from: plan.existing!.installedVersion,
                      to: plan.manifest.version,
                    })}
                  </Callout>
                ) : (
                  <div className="grid gap-2">
                    <Label className="text-muted-foreground text-xs font-medium">
                      {t("import.groupsLabel")}
                    </Label>
                    <p className="text-muted-foreground text-xs">{t("import.groupsHelp")}</p>
                    {plan.groups.map((group) => (
                      <div
                        key={group.key}
                        className="border-border-soft rounded-lg border px-4 py-3"
                      >
                        <label className="flex cursor-pointer items-start gap-2.5">
                          <Checkbox
                            className="mt-0.5"
                            checked={selected.has(group.key)}
                            onCheckedChange={(c) =>
                              setSelected((prev) => {
                                const next = new Set(prev);
                                if (c === true) next.add(group.key);
                                else next.delete(group.key);
                                return next;
                              })
                            }
                          />
                          <span className="min-w-0">
                            <span className="text-foreground text-sm font-medium">
                              {group.name}
                            </span>
                            <span className="text-muted-foreground ml-2 text-xs">
                              {t("import.resourceCount", { count: group.resources.length })}
                            </span>
                            {group.description ? (
                              <span className="text-fg-2 block text-[13px]">
                                {group.description}
                              </span>
                            ) : null}
                          </span>
                        </label>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : null}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={busy}>
              {t("import.cancel")}
            </Button>
            <Button
              onClick={onSubmit}
              disabled={
                busy ||
                !plan ||
                Boolean(plan.incompatible) ||
                (isUpdate ? !verified : !verified && !acknowledge) ||
                (!isUpdate && selected.size === 0)
              }
            >
              {isUpdate ? t("import.stage") : t("import.install")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
