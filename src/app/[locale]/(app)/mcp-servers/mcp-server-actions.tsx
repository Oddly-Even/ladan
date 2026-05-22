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

type Props = { slug: string; name: string; toolCount: number };

export function McpServerActions({ slug, name, toolCount }: Props) {
  const router = useRouter();
  const t = useTranslations("McpServers.actions");
  const tCommon = useTranslations("Common");
  const [editing, setEditing] = useState(false);
  const [newName, setNewName] = useState(name);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function onSave(e: React.FormEvent) {
    e.preventDefault();
    if (newName === name) {
      setEditing(false);
      return;
    }
    setSubmitting(true);
    try {
      await updateMcpServerAction(slug, { name: newName });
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
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setEditing(false);
                  setNewName(name);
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
