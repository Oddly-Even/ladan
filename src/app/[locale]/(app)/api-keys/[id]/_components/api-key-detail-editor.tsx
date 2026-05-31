"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { DangerZone, DangerZoneRow } from "@/components/danger-zone";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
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
  apiAccess: initialApiAccess,
  servers,
  revoked,
}: {
  apiKeyId: string;
  name: string;
  scopeKind: "all" | "restricted";
  mcpServerIds: string[];
  apiAccess: boolean;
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
  const [apiAccess, setApiAccess] = useState(initialApiAccess);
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
          ? { scopeKind: "restricted", mcpServerIds: [...selected], apiAccess }
          : { scopeKind: "all", apiAccess },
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
    <div className="grid gap-4">
      <Card>
        <CardHeader>
          <CardTitle>{t("renameSectionTitle")}</CardTitle>
          <CardDescription>{t("renameSubtitle")}</CardDescription>
        </CardHeader>
        <form onSubmit={onSaveName}>
          <CardContent>
            <Input
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className="max-w-sm"
            />
          </CardContent>
          <CardFooter className="justify-end">
            <Button type="submit" disabled={savingName || editName.trim() === name}>
              {savingName ? t("savingName") : t("saveNameButton")}
            </Button>
          </CardFooter>
        </form>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("scopeSectionTitle")}</CardTitle>
          <CardDescription>{t("scopeSectionSubtitle")}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-2">
          <RadioGroup
            value={scopeKind}
            onValueChange={(v) => setScopeKind(v as "all" | "restricted")}
          >
            <Label className="flex items-start gap-2 text-sm font-normal">
              <RadioGroupItem value="all" className="mt-0.5" />
              <span className="font-medium">{t("scopeSectionTitle")}</span>
            </Label>
            <Label className="flex items-start gap-2 text-sm font-normal">
              <RadioGroupItem value="restricted" className="mt-0.5" />
              <span className="font-medium">Restricted</span>
            </Label>
          </RadioGroup>
          {scopeKind === "restricted" ? (
            <div className="border-border bg-surface-1 grid max-h-56 gap-1 overflow-y-auto rounded-md border p-1">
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
                })
              )}
            </div>
          ) : null}
          <label className="flex items-start gap-2 text-sm">
            <Checkbox
              checked={apiAccess}
              onCheckedChange={(checked) => setApiAccess(!!checked)}
              className="mt-0.5"
            />
            <div className="grid gap-0.5">
              <span className="font-medium">{t("apiAccessLabel")}</span>
              <span className="text-muted-foreground text-[11px]">{t("apiAccessHelp")}</span>
            </div>
          </label>
        </CardContent>
        <CardFooter className="justify-end">
          <Button onClick={onSaveScope} disabled={savingScope}>
            {savingScope ? t("savingScope") : t("saveScopeButton")}
          </Button>
        </CardFooter>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("rotateSectionTitle")}</CardTitle>
          <CardDescription>{t("rotateSubtitle")}</CardDescription>
        </CardHeader>
        <CardContent>
          <Button variant="outline" onClick={onRotate} disabled={rotating || revoked}>
            {rotating ? t("rotating") : t("rotateButton")}
          </Button>
        </CardContent>
      </Card>

      <DangerZone title={t("dangerZoneTitle")} description={t("dangerZoneSubtitle")}>
        <DangerZoneRow
          title={t("revokeSectionTitle")}
          description={t("revokeSubtitle")}
          action={
            revoked ? (
              <span className="text-muted-foreground text-[12px]">{t("revokedAlready")}</span>
            ) : (
              <Button variant="outline" onClick={onRevoke} disabled={revoking}>
                {revoking ? t("revoking") : t("revokeButton")}
              </Button>
            )
          }
        />
        <DangerZoneRow
          title={t("deleteSectionTitle")}
          description={t("deleteSubtitle")}
          action={
            <Button variant="destructive" onClick={onDelete} disabled={deleting}>
              {deleting ? t("deleting") : t("deleteButton")}
            </Button>
          }
        />
      </DangerZone>
    </div>
  );
}
