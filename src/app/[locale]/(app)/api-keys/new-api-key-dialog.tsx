"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { createApiKeyAction } from "@/app/actions/api-keys";

type ServerOption = { id: string; slug: string; name: string };

export function NewApiKeyDialog({ servers }: { servers: ServerOption[] }) {
  const t = useTranslations("ApiKeys");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [scopeKind, setScopeKind] = useState<"all" | "restricted">("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [apiAccess, setApiAccess] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  function reset() {
    setName("");
    setScopeKind("all");
    setSelected(new Set());
    setApiAccess(true);
    setSubmitting(false);
  }

  function close() {
    setOpen(false);
    setTimeout(reset, 200);
  }

  function toggleServer(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      toast.error(t("errors.nameRequired"));
      return;
    }
    if (scopeKind === "restricted" && selected.size === 0) {
      toast.error(t("errors.scopeRequired"));
      return;
    }
    setSubmitting(true);
    try {
      const created =
        scopeKind === "restricted"
          ? await createApiKeyAction({
              name: name.trim(),
              scopeKind: "restricted",
              mcpServerIds: [...selected],
              apiAccess,
            })
          : await createApiKeyAction({ name: name.trim(), scopeKind: "all", apiAccess });
      if (typeof window !== "undefined") {
        window.sessionStorage.setItem(`api-key-bearer:${created.id}`, created.cleartext);
      }
      toast.success(t("toast.created"));
      close();
      router.push(`/api-keys/${created.id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.createFailed"));
      setSubmitting(false);
    }
  }

  return (
    <>
      <Button onClick={() => setOpen(true)}>{t("page.newButton")}</Button>
      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(o) : close())}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("newDialog.title")}</DialogTitle>
            <DialogDescription>{t("newDialog.description")}</DialogDescription>
          </DialogHeader>
          <form onSubmit={onSubmit} className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="api-key-name">{t("newDialog.nameLabel")}</Label>
              <Input
                id="api-key-name"
                required
                placeholder={t("newDialog.namePlaceholder")}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div className="grid gap-2">
              <Label>{t("newDialog.scopeLabel")}</Label>
              <RadioGroup
                value={scopeKind}
                onValueChange={(v) => setScopeKind(v as "all" | "restricted")}
              >
                <label className="flex items-start gap-2 text-sm">
                  <RadioGroupItem value="all" className="mt-0.5" />
                  <div className="grid gap-0.5">
                    <span className="font-medium">{t("newDialog.scopeAll")}</span>
                    <span className="text-muted-foreground text-[11px]">
                      {t("newDialog.scopeAllHelp")}
                    </span>
                  </div>
                </label>
                <label className="flex items-start gap-2 text-sm">
                  <RadioGroupItem value="restricted" className="mt-0.5" />
                  <div className="grid gap-0.5">
                    <span className="font-medium">{t("newDialog.scopeRestricted")}</span>
                    <span className="text-muted-foreground text-[11px]">
                      {t("newDialog.scopeRestrictedHelp")}
                    </span>
                  </div>
                </label>
              </RadioGroup>

              {scopeKind === "restricted" ? (
                servers.length === 0 ? (
                  <p className="border-border-subtle text-muted-foreground rounded-md border border-dashed px-3 py-4 text-center text-[12px]">
                    {t("newDialog.noServersAvailable")}
                  </p>
                ) : (
                  <div className="border-border bg-surface-1 grid max-h-56 gap-1 overflow-y-auto rounded-md border p-1">
                    {servers.map((s) => {
                      const isChecked = selected.has(s.id);
                      return (
                        <label
                          key={s.id}
                          className={cn(
                            "hover:bg-surface-2 flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-sm transition-colors",
                          )}
                        >
                          <Checkbox
                            checked={isChecked}
                            onCheckedChange={() => toggleServer(s.id)}
                            className="mt-0.5"
                          />
                          <div className="grid min-w-0 gap-0.5">
                            <span className="truncate font-medium">{s.name}</span>
                            <span className="text-muted-foreground font-mono text-[11px]">
                              {s.slug}
                            </span>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )
              ) : null}
            </div>

            <div className="grid gap-2">
              <label className="flex items-start gap-2 text-sm">
                <Checkbox
                  checked={apiAccess}
                  onCheckedChange={(checked) => setApiAccess(!!checked)}
                  className="mt-0.5"
                />
                <div className="grid gap-0.5">
                  <span className="font-medium">{t("newDialog.apiAccessLabel")}</span>
                  <span className="text-muted-foreground text-[11px]">
                    {t("newDialog.apiAccessHelp")}
                  </span>
                </div>
              </label>
            </div>

            <DialogFooter>
              <Button type="button" variant="ghost" onClick={close} disabled={submitting}>
                {tCommon("cancel")}
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting ? t("newDialog.creating") : t("newDialog.create")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
