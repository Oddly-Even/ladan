"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TagCombobox } from "@/components/ui/creatable-combobox";
import { USER_ROLES, type UserRole } from "@/lib/auth/rbac";

const DEPT_PREFIX = "dept:";
const toDomainName = (key: string) =>
  key.startsWith(DEPT_PREFIX) ? key.slice(DEPT_PREFIX.length) : key;
import {
  deleteUserAction,
  disableUserAction,
  enableUserAction,
  resetUserPasswordAction,
  setUserDomainsAction,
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
  email,
  role,
  source,
  disabled,
  isSelf,
  domains,
  knownDomains,
}: {
  userId: string;
  username: string;
  email: string | null;
  role: UserRole;
  source: "local" | "idp";
  disabled: boolean;
  isSelf: boolean;
  domains: string[];
  knownDomains: string[];
}) {
  const t = useTranslations("Users");
  const tDetail = useTranslations("Users.detail");
  const tRoles = useTranslations("Roles");
  const router = useRouter();

  const [editUsername, setEditUsername] = useState(username);
  const [editEmail, setEditEmail] = useState(email ?? "");
  const [savingProfile, setSavingProfile] = useState(false);

  const [newPassword, setNewPassword] = useState("");
  const [resetting, setResetting] = useState(false);

  const [editRole, setEditRole] = useState<UserRole>(role);
  const [savingRole, setSavingRole] = useState(false);

  const [editDomains, setEditDomains] = useState<string[]>(domains.map(toDomainName));
  const [savingDomains, setSavingDomains] = useState(false);
  const domainSuggestions = [...new Set(knownDomains.map(toDomainName))].sort();

  async function onSaveDomains() {
    setSavingDomains(true);
    try {
      const stored = await setUserDomainsAction(userId, { domainKeys: editDomains });
      setEditDomains(stored.map(toDomainName));
      toast.success(t("toast.saved"));
      router.refresh();
    } catch (err) {
      toast.error(translateError(err instanceof Error ? err.message : "", t));
    } finally {
      setSavingDomains(false);
    }
  }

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

  const profileChanged = editUsername.trim() !== username || (editEmail.trim() || null) !== email;

  async function onSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!profileChanged) return;
    setSavingProfile(true);
    try {
      await updateUserProfileAction(userId, {
        username: editUsername.trim(),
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
    <div className="grid gap-4">
      <Card>
        <CardHeader>
          <CardTitle>{tDetail("renameSectionTitle")}</CardTitle>
          <CardDescription>{tDetail("renameSubtitle")}</CardDescription>
        </CardHeader>
        <form onSubmit={onSaveProfile}>
          <CardContent className="grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="u-username">{t("newDialog.usernameLabel")}</Label>
              <Input
                id="u-username"
                value={editUsername}
                onChange={(e) => setEditUsername(e.target.value)}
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
          </CardContent>
          <CardFooter className="justify-end">
            <Button type="submit" disabled={!profileChanged || savingProfile}>
              {savingProfile ? tDetail("savingProfile") : tDetail("saveProfile")}
            </Button>
          </CardFooter>
        </form>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tDetail("roleSectionTitle")}</CardTitle>
          <CardDescription>{tDetail("roleSubtitle")}</CardDescription>
        </CardHeader>
        {source === "local" && !isSelf ? (
          <form onSubmit={onSaveRole}>
            <CardContent className="grid gap-1.5">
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
            </CardContent>
            <CardFooter className="justify-end">
              <Button type="submit" disabled={editRole === role || savingRole}>
                {savingRole ? tDetail("savingRole") : tDetail("saveRole")}
              </Button>
            </CardFooter>
          </form>
        ) : (
          <CardContent className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Badge variant="soft">{tRoles(role)}</Badge>
            <span className="text-muted-foreground text-[12px]">
              {source === "idp"
                ? tDetail("roleIdpManaged")
                : isSelf
                  ? tDetail("roleSelfLocked")
                  : ""}
            </span>
          </CardContent>
        )}
      </Card>

      {editRole === "scoped_editor" && source === "local" && !isSelf ? (
        <Card>
          <CardHeader>
            <CardTitle>{tDetail("domainsSectionTitle")}</CardTitle>
            <CardDescription>{tDetail("domainsSubtitle")}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-1.5">
            <Label htmlFor="u-domains">{tDetail("domainsLabel")}</Label>
            <TagCombobox
              value={editDomains}
              onChange={setEditDomains}
              suggestions={domainSuggestions}
              placeholder={tDetail("domainsPlaceholder")}
              createLabel={(q) => tDetail("domainsCreate", { name: q })}
              emptyText={tDetail("domainsEmpty")}
            />
            <p className="text-muted-foreground text-[12px]">{tDetail("domainsHint")}</p>
          </CardContent>
          <CardFooter className="justify-end">
            <Button onClick={onSaveDomains} disabled={savingDomains}>
              {savingDomains ? tDetail("savingDomains") : tDetail("saveDomains")}
            </Button>
          </CardFooter>
        </Card>
      ) : null}

      {source === "local" ? (
        <Card>
          <CardHeader>
            <CardTitle>{tDetail("resetPasswordSectionTitle")}</CardTitle>
            <CardDescription>{tDetail("resetPasswordSubtitle")}</CardDescription>
          </CardHeader>
          <form onSubmit={onResetPassword}>
            <CardContent className="grid gap-1.5">
              <Label htmlFor="u-newpw">{tDetail("newPasswordLabel")}</Label>
              <Input
                id="u-newpw"
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
            </CardContent>
            <CardFooter className="justify-end">
              <Button type="submit" disabled={resetting || newPassword.length < MIN_PASSWORD}>
                {resetting ? tDetail("resettingPassword") : tDetail("resetPasswordButton")}
              </Button>
            </CardFooter>
          </form>
        </Card>
      ) : null}

      {!isSelf ? (
        <DangerZone title={tDetail("dangerZoneTitle")} description={tDetail("dangerZoneSubtitle")}>
          <DangerZoneRow
            title={tDetail("disableSectionTitle")}
            description={tDetail("disableSubtitle")}
            action={
              <Button variant="outline" onClick={onToggleDisabled} disabled={disabling}>
                {disabled ? tDetail("enableButton") : tDetail("disableButton")}
              </Button>
            }
          />
          <DangerZoneRow
            title={tDetail("deleteSectionTitle")}
            description={tDetail("deleteSubtitle")}
            action={
              <Button variant="destructive" onClick={onDelete} disabled={deleting}>
                {deleting ? tDetail("deleting") : tDetail("deleteButton")}
              </Button>
            }
          />
        </DangerZone>
      ) : null}
    </div>
  );
}
