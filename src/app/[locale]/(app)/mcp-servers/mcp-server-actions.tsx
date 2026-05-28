"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { deleteMcpServerAction, updateMcpServerAction } from "@/app/actions/mcp-servers";
import { AuthModeBadge } from "./auth-mode-badge";

type Props = {
  slug: string;
  name: string;
  toolCount: number;
  /** Read-only — surfaced so the edit dialog can show mode + (for oauth) gate the scopes editor. */
  authMode: "api_key" | "oauth" | "none";
  /**
   * Current per-server scopes. `null` means "inherits OAUTH_DEFAULT_SCOPES"; `[]` means
   * "no scope check" override; non-empty array is the explicit replacement list.
   */
  requiredScopes: string[] | null;
};

export function McpServerActions({ slug, name, toolCount, authMode, requiredScopes }: Props) {
  const router = useRouter();
  const t = useTranslations("McpServers.actions");
  const tAuth = useTranslations("McpServers.authMode");
  const tCommon = useTranslations("Common");
  const [editing, setEditing] = useState(false);
  const [newName, setNewName] = useState(name);
  // Tri-state mirror of `requiredScopes`. `inheritScopes=true` round-trips to NULL on save
  // (deployment defaults); false sends the explicit `scopesOverride` array (possibly empty).
  const initialInherit = requiredScopes === null;
  const [inheritScopes, setInheritScopes] = useState(initialInherit);
  const [scopesOverride, setScopesOverride] = useState<string[]>(requiredScopes ?? []);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  function resetForm() {
    setNewName(name);
    setInheritScopes(initialInherit);
    setScopesOverride(requiredScopes ?? []);
  }

  function scopesUnchanged(): boolean {
    if (inheritScopes !== initialInherit) return false;
    if (inheritScopes) return true; // both NULL
    // both override — compare arrays order-insensitively
    const a = [...scopesOverride].sort();
    const b = [...(requiredScopes ?? [])].sort();
    if (a.length !== b.length) return false;
    return a.every((v, i) => v === b[i]);
  }

  async function onSave(e: React.FormEvent) {
    e.preventDefault();
    const nameChanged = newName !== name;
    const scopesChanged = authMode === "oauth" && !scopesUnchanged();
    if (!nameChanged && !scopesChanged) {
      setEditing(false);
      return;
    }
    setSubmitting(true);
    try {
      const patch: { name?: string; requiredScopes?: string[] | null } = {};
      if (nameChanged) patch.name = newName;
      if (scopesChanged) {
        patch.requiredScopes = inheritScopes ? null : scopesOverride;
      }
      await updateMcpServerAction(slug, patch);
      toast.success(t("toastUpdated"));
      router.refresh();
      setEditing(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastUpdateFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  async function onDelete() {
    setSubmitting(true);
    try {
      const result = await deleteMcpServerAction(slug);
      if (!result.found) {
        toast.message(t("toastAlreadyGone"));
      } else {
        toast.success(t("toastDeleted"));
      }
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastDeleteFailed"));
    } finally {
      setSubmitting(false);
      setConfirmingDelete(false);
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button size="icon-sm" variant="ghost" aria-label={t("ariaLabel")}>
              <MoreHorizontal />
            </Button>
          }
        />
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => setEditing(true)}>
            <Pencil />
            {tCommon("edit")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => setConfirmingDelete(true)}>
            <Trash2 />
            {tCommon("delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("edit.title")}</DialogTitle>
            <DialogDescription>
              {t.rich("edit.description", {
                slug,
                code: (c) => <code>{c}</code>,
              })}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={onSave} className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="name">{t("edit.nameLabel")}</Label>
              <Input
                id="name"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
            </div>

            <div className="grid gap-2">
              <div className="flex items-center justify-between">
                <Label>{tAuth("label")}</Label>
                <AuthModeBadge
                  mode={authMode}
                  label={
                    authMode === "oauth"
                      ? tAuth("oauth")
                      : authMode === "none"
                        ? tAuth("none")
                        : tAuth("apiKey")
                  }
                  className="text-[10px]"
                />
              </div>
              <p className="text-muted-foreground text-[11px]">{tAuth("immutableHelp")}</p>
            </div>

            {authMode === "oauth" ? (
              <div className="border-border bg-surface-2/40 grid gap-3 rounded-md border p-3">
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={inheritScopes}
                    onChange={(e) => setInheritScopes(e.target.checked)}
                  />
                  <div className="grid gap-0.5">
                    <span className="font-medium">{tAuth("inheritDefaults")}</span>
                    <span className="text-muted-foreground text-[11px]">
                      {tAuth("inheritDefaultsHelp")}
                    </span>
                  </div>
                </label>

                {!inheritScopes ? (
                  <div className="grid gap-1.5">
                    <Label htmlFor="edit-scopes-override">{tAuth("overrideLabel")}</Label>
                    <Input
                      id="edit-scopes-override"
                      placeholder="mcp:knowledge.search mcp:admin"
                      value={scopesOverride.join(" ")}
                      onChange={(e) =>
                        setScopesOverride(
                          e.target.value
                            .split(/\s+/)
                            .map((s) => s.trim())
                            .filter((s) => s.length > 0),
                        )
                      }
                    />
                    <p className="text-muted-foreground text-[11px]">
                      {scopesOverride.length === 0
                        ? tAuth("overrideEmptyHelp")
                        : tAuth("overrideHelp")}
                    </p>
                  </div>
                ) : null}
              </div>
            ) : null}

            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setEditing(false);
                  resetForm();
                }}
              >
                {tCommon("cancel")}
              </Button>
              <Button type="submit" disabled={submitting || !newName}>
                {submitting ? tCommon("saving") : tCommon("save")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("delete.title")}</DialogTitle>
            <DialogDescription className="grid gap-2">
              <span>
                {t.rich("delete.body", {
                  slug,
                  toolCount,
                  code: (c) => <code>{c}</code>,
                  strong: (c) => <strong>{c}</strong>,
                })}
              </span>
              <span>
                {t.rich("delete.note", {
                  em: (c) => <em>{c}</em>,
                })}
              </span>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setConfirmingDelete(false)}
              disabled={submitting}
            >
              {tCommon("cancel")}
            </Button>
            <Button variant="destructive" onClick={onDelete} disabled={submitting}>
              {submitting ? t("delete.deleting") : tCommon("delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
