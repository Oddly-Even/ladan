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
import { USER_ROLES, type UserRole } from "@/lib/auth/rbac";
import {
  deleteUserAction,
  disableUserAction,
  enableUserAction,
  resetUserPasswordAction,
  setUserRoleAction,
  updateUserProfileAction,
} from "@/app/actions/users";

const MIN_PASSWORD = 12;

function translateError(message: string, t: ReturnType<typeof useTranslations>): string {
  if (message === "username_taken") return t("errors.usernameTaken");
  if (message === "not_found") return t("errors.notFound");
  if (message === "delete_self_forbidden") return t("errors.deleteSelfForbidden");
  if (message === "disable_self_forbidden") return t("errors.disableSelfForbidden");
  if (message === "idp_row_read_only") return t("errors.idpRowReadOnly");
  if (message === "last_admin") return t("errors.lastAdmin");
  return message;
}

export function UserDetailEditor({
  userId,
  username,
  displayName,
  email,
  role,
  source,
  disabled,
  isSelf,
}: {
  userId: string;
  username: string;
  displayName: string;
  email: string | null;
  role: UserRole;
  source: "local" | "idp";
  disabled: boolean;
  isSelf: boolean;
}) {
  const t = useTranslations("Users");
  const tDetail = useTranslations("Users.detail");
  const tRoles = useTranslations("Roles");
  const router = useRouter();

  const [editUsername, setEditUsername] = useState(username);
  const [editDisplay, setEditDisplay] = useState(displayName);
  const [editEmail, setEditEmail] = useState(email ?? "");
  const [savingProfile, setSavingProfile] = useState(false);

  const [newPassword, setNewPassword] = useState("");
  const [resetting, setResetting] = useState(false);

  const [editRole, setEditRole] = useState<UserRole>(role);
  const [savingRole, setSavingRole] = useState(false);

  const [disabling, setDisabling] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function onSaveRole(e: React.FormEvent) {
    e.preventDefault();
    if (editRole === role) return;
    setSavingRole(true);
    try {
      await setUserRoleAction(userId, editRole);
      toast.success(t("toast.roleSaved"));
      router.refresh();
    } catch (err) {
      toast.error(translateError(err instanceof Error ? err.message : "", t));
    } finally {
      setSavingRole(false);
    }
  }

  const profileChanged =
    editUsername.trim() !== username ||
    editDisplay.trim() !== displayName ||
    (editEmail.trim() || null) !== email;

  async function onSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!profileChanged) return;
    setSavingProfile(true);
    try {
      await updateUserProfileAction(userId, {
        username: editUsername.trim(),
        displayName: editDisplay.trim(),
        email: editEmail.trim() ? editEmail.trim() : null,
      });
      toast.success(t("toast.saved"));
      router.refresh();
    } catch (err) {
      toast.error(translateError(err instanceof Error ? err.message : "", t));
    } finally {
      setSavingProfile(false);
    }
  }

  async function onResetPassword(e: React.FormEvent) {
    e.preventDefault();
    if (newPassword.length < MIN_PASSWORD) {
      toast.error(t("errors.passwordTooShort"));
      return;
    }
    setResetting(true);
    try {
      await resetUserPasswordAction(userId, { newPassword });
      toast.success(t("toast.passwordReset"));
      setNewPassword("");
      router.refresh();
    } catch (err) {
      toast.error(translateError(err instanceof Error ? err.message : "", t));
    } finally {
      setResetting(false);
    }
  }

  async function onToggleDisabled() {
    if (!disabled && !window.confirm(tDetail("disableConfirm"))) return;
    setDisabling(true);
    try {
      if (disabled) {
        await enableUserAction(userId);
        toast.success(t("toast.enabled"));
      } else {
        await disableUserAction(userId);
        toast.success(t("toast.disabled"));
      }
      router.refresh();
    } catch (err) {
      toast.error(translateError(err instanceof Error ? err.message : "", t));
    } finally {
      setDisabling(false);
    }
  }

  async function onDelete() {
    if (!window.confirm(tDetail("deleteConfirm"))) return;
    setDeleting(true);
    try {
      await deleteUserAction(userId);
      toast.success(t("toast.deleted"));
      router.push("/users");
    } catch (err) {
      toast.error(translateError(err instanceof Error ? err.message : "", t));
      setDeleting(false);
    }
  }

  return (
    <div className="grid gap-8">
      <section className="grid gap-2">
        <h2 className="text-base font-medium tracking-[-0.01em]">
          {tDetail("renameSectionTitle")}
        </h2>
        <p className="text-muted-foreground text-[12px]">{tDetail("renameSubtitle")}</p>
        <form onSubmit={onSaveProfile} className="mt-2 grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="u-username">{t("newDialog.usernameLabel")}</Label>
            <Input
              id="u-username"
              value={editUsername}
              onChange={(e) => setEditUsername(e.target.value)}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="u-display">{t("newDialog.displayNameLabel")}</Label>
            <Input
              id="u-display"
              value={editDisplay}
              onChange={(e) => setEditDisplay(e.target.value)}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="u-email">{t("newDialog.emailLabel")}</Label>
            <Input
              id="u-email"
              type="email"
              value={editEmail}
              onChange={(e) => setEditEmail(e.target.value)}
            />
          </div>
          <div className="flex justify-end">
            <Button type="submit" disabled={!profileChanged || savingProfile}>
              {savingProfile ? tDetail("savingProfile") : tDetail("saveProfile")}
            </Button>
          </div>
        </form>
      </section>

      <section className="grid gap-2">
        <h2 className="text-base font-medium tracking-[-0.01em]">{tDetail("roleSectionTitle")}</h2>
        <p className="text-muted-foreground text-[12px]">{tDetail("roleSubtitle")}</p>
        {source === "local" && !isSelf ? (
          <form onSubmit={onSaveRole} className="mt-2 grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="u-role">{tRoles("label")}</Label>
              <Select value={editRole} onValueChange={(v) => v && setEditRole(v as UserRole)}>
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
            <div className="flex justify-end">
              <Button type="submit" disabled={editRole === role || savingRole}>
                {savingRole ? tDetail("savingRole") : tDetail("saveRole")}
              </Button>
            </div>
          </form>
        ) : (
          <p className="text-foreground mt-1 text-[13px]">
            {tRoles(role)}
            {source === "idp"
              ? ` · ${tDetail("roleIdpManaged")}`
              : isSelf
                ? ` · ${tDetail("roleSelfLocked")}`
                : ""}
          </p>
        )}
      </section>

      {source === "local" ? (
        <section className="grid gap-2">
          <h2 className="text-base font-medium tracking-[-0.01em]">
            {tDetail("resetPasswordSectionTitle")}
          </h2>
          <p className="text-muted-foreground text-[12px]">{tDetail("resetPasswordSubtitle")}</p>
          <form onSubmit={onResetPassword} className="mt-2 grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="u-newpw">{tDetail("newPasswordLabel")}</Label>
              <Input
                id="u-newpw"
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
            </div>
            <div className="flex justify-end">
              <Button type="submit" disabled={resetting || newPassword.length < MIN_PASSWORD}>
                {resetting ? tDetail("resettingPassword") : tDetail("resetPasswordButton")}
              </Button>
            </div>
          </form>
        </section>
      ) : null}

      {!isSelf ? (
        <section className="grid gap-2">
          <h2 className="text-base font-medium tracking-[-0.01em]">
            {tDetail("disableSectionTitle")}
          </h2>
          <p className="text-muted-foreground text-[12px]">{tDetail("disableSubtitle")}</p>
          <div className="mt-2">
            <Button variant="outline" onClick={onToggleDisabled} disabled={disabling}>
              {disabled ? tDetail("enableButton") : tDetail("disableButton")}
            </Button>
          </div>
        </section>
      ) : null}

      {!isSelf ? (
        <section className="grid gap-2">
          <h2 className="text-base font-medium tracking-[-0.01em]">
            {tDetail("deleteSectionTitle")}
          </h2>
          <p className="text-muted-foreground text-[12px]">{tDetail("deleteSubtitle")}</p>
          <div className="mt-2">
            <Button variant="destructive" onClick={onDelete} disabled={deleting}>
              {deleting ? tDetail("deleting") : tDetail("deleteButton")}
            </Button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
