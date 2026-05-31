"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { FormDialog } from "@/components/ui/form-dialog";
import { USER_ROLES, type UserRole } from "@/lib/auth/rbac";
import { createLocalUserAction } from "@/app/actions/users";

const MIN_PASSWORD = 12;

export function NewUserDialog() {
  const t = useTranslations("Users");
  const tRoles = useTranslations("Roles");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // Least privilege by default — an admin can promote explicitly.
  const [role, setRole] = useState<UserRole>("editor");
  const [submitting, setSubmitting] = useState(false);

  function reset() {
    setUsername("");
    setDisplayName("");
    setEmail("");
    setPassword("");
    setRole("editor");
    setSubmitting(false);
  }

  function close() {
    setOpen(false);
    setTimeout(reset, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!username.trim()) {
      toast.error(t("errors.usernameRequired"));
      return;
    }
    if (password.length < MIN_PASSWORD) {
      toast.error(t("errors.passwordTooShort"));
      return;
    }
    setSubmitting(true);
    try {
      await createLocalUserAction({
        username: username.trim(),
        displayName: displayName.trim() || username.trim(),
        email: email.trim() ? email.trim() : null,
        password,
        role,
      });
      toast.success(t("toast.created"));
      close();
      router.refresh();
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      if (message === "username_taken") toast.error(t("errors.usernameTaken"));
      else toast.error(message || t("errors.usernameRequired"));
      setSubmitting(false);
    }
  }

  return (
    <>
      <Button onClick={() => setOpen(true)}>{t("page.newButton")}</Button>
      <FormDialog
        open={open}
        onOpenChange={(o) => (o ? setOpen(o) : close())}
        title={t("newDialog.title")}
        description={t("newDialog.description")}
        onSubmit={onSubmit}
        submitLabel={submitting ? t("newDialog.creating") : t("newDialog.create")}
        submitting={submitting}
      >
        <div className="grid gap-2">
          <Label htmlFor="u-username">{t("newDialog.usernameLabel")}</Label>
          <Input
            id="u-username"
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="u-displayName">{t("newDialog.displayNameLabel")}</Label>
          <Input
            id="u-displayName"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="u-email">{t("newDialog.emailLabel")}</Label>
          <Input
            id="u-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="u-role">{tRoles("label")}</Label>
          <Select value={role} onValueChange={(v) => v && setRole(v as UserRole)}>
            <SelectTrigger id="u-role">
              <SelectValue>{(v: unknown) => (v ? tRoles(v as UserRole) : "")}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {USER_ROLES.map((r) => (
                <SelectItem key={r} value={r}>
                  {tRoles(r)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="u-password">{t("newDialog.passwordLabel")}</Label>
          <Input
            id="u-password"
            type="password"
            autoComplete="new-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <p className="text-muted-foreground text-[11px]">{t("newDialog.passwordHint")}</p>
        </div>
      </FormDialog>
    </>
  );
}
