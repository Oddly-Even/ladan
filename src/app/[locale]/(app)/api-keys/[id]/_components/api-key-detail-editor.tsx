"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import { Check } from "lucide-react";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import {
  deleteApiKeyAction,
  revokeApiKeyAction,
  rotateApiKeyAction,
  setApiKeyScopeAction,
  updateApiKeyAction,
} from "@/app/actions/api-keys";

type ServerOption = { id: string; slug: string; name: string };

export function ApiKeyDetailEditor({
  apiKeyId,
  name,
  scopeKind: initialScopeKind,
  mcpServerIds: initialMcpServerIds,
  servers,
  revoked,
}: {
  apiKeyId: string;
  name: string;
  scopeKind: "all" | "restricted";
  mcpServerIds: string[];
  servers: ServerOption[];
  revoked: boolean;
}) {
  const t = useTranslations("ApiKeys.detail");
  const tToast = useTranslations("ApiKeys.toast");
  const tErr = useTranslations("ApiKeys.errors");
  const router = useRouter();

  const [editName, setEditName] = useState(name);
  const [scopeKind, setScopeKind] = useState<"all" | "restricted">(initialScopeKind);
  const [selected, setSelected] = useState<Set<string>>(new Set(initialMcpServerIds));
  const [savingName, setSavingName] = useState(false);
  const [savingScope, setSavingScope] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [deleting, setDeleting] = useState(false);

  function toggleServer(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function onSaveName(e: React.FormEvent) {
    e.preventDefault();
    if (editName.trim() === name) return;
    setSavingName(true);
    try {
      await updateApiKeyAction(apiKeyId, { name: editName.trim() });
      toast.success(tToast("renamed"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tErr("updateFailed"));
    } finally {
      setSavingName(false);
    }
  }

  async function onSaveScope() {
    if (scopeKind === "restricted" && selected.size === 0) {
      toast.error(tErr("scopeRequired"));
      return;
    }
    setSavingScope(true);
    try {
      await setApiKeyScopeAction(
        apiKeyId,
        scopeKind === "restricted"
          ? { scopeKind: "restricted", mcpServerIds: [...selected] }
          : { scopeKind: "all" },
      );
      toast.success(tToast("scopeSaved"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tErr("updateFailed"));
    } finally {
      setSavingScope(false);
    }
  }

  async function onRotate() {
    if (!window.confirm(t("rotateConfirm"))) return;
    setRotating(true);
    try {
      const rotated = await rotateApiKeyAction(apiKeyId);
      window.sessionStorage.setItem(`api-key-bearer:${apiKeyId}`, rotated.cleartext);
      toast.success(tToast("rotated"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tErr("rotateFailed"));
    } finally {
      setRotating(false);
    }
  }

  async function onRevoke() {
    if (!window.confirm(t("revokeConfirm"))) return;
    setRevoking(true);
    try {
      await revokeApiKeyAction(apiKeyId);
      toast.success(tToast("revoked"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tErr("revokeFailed"));
    } finally {
      setRevoking(false);
    }
  }

  async function onDelete() {
    if (!window.confirm(t("deleteConfirm"))) return;
    setDeleting(true);
    try {
      await deleteApiKeyAction(apiKeyId);
      toast.success(tToast("deleted"));
      router.push("/api-keys");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tErr("updateFailed"));
      setDeleting(false);
    }
  }

  return (
    <div className="grid gap-8">
      <section className="grid gap-2">
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("renameSectionTitle")}</h2>
        <p className="text-muted-foreground text-[12px]">{t("renameSubtitle")}</p>
        <form onSubmit={onSaveName} className="mt-2 flex items-center gap-2">
          <Input
            value={editName}
            onChange={(e) => setEditName(e.target.value)}
            className="max-w-sm"
          />
          <Button type="submit" disabled={savingName || editName.trim() === name}>
            {savingName ? t("savingScope") : t("saveScopeButton")}
          </Button>
        </form>
      </section>

      <section className="grid gap-2">
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("scopeSectionTitle")}</h2>
        <p className="text-muted-foreground text-[12px]">{t("scopeSectionSubtitle")}</p>
        <div className="mt-2 grid gap-2">
          <Label className="flex items-start gap-2 text-sm font-normal">
            <input
              type="radio"
              name="detail-scope"
              className="mt-1"
              checked={scopeKind === "all"}
              onChange={() => setScopeKind("all")}
            />
            <span className="font-medium">{t("scopeSectionTitle")}</span>
          </Label>
          <Label className="flex items-start gap-2 text-sm font-normal">
            <input
              type="radio"
              name="detail-scope"
              className="mt-1"
              checked={scopeKind === "restricted"}
              onChange={() => setScopeKind("restricted")}
            />
            <span className="font-medium">Restricted</span>
          </Label>
        </div>
        {scopeKind === "restricted" ? (
          <div className="border-border bg-surface-1 mt-2 grid max-h-56 gap-1 overflow-y-auto rounded-md border p-1">
            {servers.length === 0 ? (
              <p className="text-muted-foreground py-4 text-center text-[12px]">
                No api_key-mode MCP servers exist yet.
              </p>
            ) : (
              servers.map((s) => {
                const isChecked = selected.has(s.id);
                return (
                  <label
                    key={s.id}
                    className={cn(
                      "hover:bg-surface-2 flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-sm transition-colors",
                    )}
                  >
                    <CheckboxPrimitive.Root
                      checked={isChecked}
                      onCheckedChange={() => toggleServer(s.id)}
                      className={cn(
                        "border-border bg-background mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border transition-colors",
                        "data-checked:border-brand data-checked:bg-brand",
                      )}
                    >
                      <CheckboxPrimitive.Indicator className="text-brand-foreground">
                        <Check className="size-3" strokeWidth={3} />
                      </CheckboxPrimitive.Indicator>
                    </CheckboxPrimitive.Root>
                    <div className="grid min-w-0 gap-0.5">
                      <span className="truncate font-medium">{s.name}</span>
                      <span className="text-muted-foreground font-mono text-[11px]">{s.slug}</span>
                    </div>
                  </label>
                );
              })
            )}
          </div>
        ) : null}
        <div className="mt-2 flex justify-end">
          <Button onClick={onSaveScope} disabled={savingScope}>
            {savingScope ? t("savingScope") : t("saveScopeButton")}
          </Button>
        </div>
      </section>

      <section className="grid gap-2">
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("rotateSectionTitle")}</h2>
        <p className="text-muted-foreground text-[12px]">{t("rotateSubtitle")}</p>
        <div className="mt-2">
          <Button variant="outline" onClick={onRotate} disabled={rotating || revoked}>
            {rotating ? t("rotating") : t("rotateButton")}
          </Button>
        </div>
      </section>

      {revoked ? (
        <section className="grid gap-2">
          <p className="text-muted-foreground text-[12px]">{t("revokedAlready")}</p>
        </section>
      ) : (
        <section className="grid gap-2">
          <h2 className="text-base font-medium tracking-[-0.01em]">{t("revokeSectionTitle")}</h2>
          <p className="text-muted-foreground text-[12px]">{t("revokeSubtitle")}</p>
          <div className="mt-2">
            <Button variant="outline" onClick={onRevoke} disabled={revoking}>
              {revoking ? t("revoking") : t("revokeButton")}
            </Button>
          </div>
        </section>
      )}

      <section className="grid gap-2">
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("deleteSectionTitle")}</h2>
        <p className="text-muted-foreground text-[12px]">{t("deleteSubtitle")}</p>
        <div className="mt-2">
          <Button variant="destructive" onClick={onDelete} disabled={deleting}>
            {deleting ? t("deleting") : t("deleteButton")}
          </Button>
        </div>
      </section>
    </div>
  );
}
