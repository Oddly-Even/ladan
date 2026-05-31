"use server";

import { revalidatePath } from "next/cache";
import { z } from "@/lib/openapi/zod";
import { requireCan } from "@/lib/auth/authz";
import { withAudit } from "@/lib/audit/audited";
import { USER_ROLES } from "@/lib/auth/rbac";
import {
  createLocalUser,
  deleteUser,
  disableUser,
  enableUser,
  LastAdminError,
  listUsers,
  loadUserById,
  renameUser,
  setUserPassword,
  setUserRole,
} from "@/lib/auth/users";

const UsernameSchema = z.string().min(1).max(120);
const DisplayNameSchema = z.string().min(1).max(200);
const EmailSchema = z.string().email().max(200);
const PasswordSchema = z.string().min(12).max(256);
const RoleSchema = z.enum(USER_ROLES);

const CreateLocalSchema = z.object({
  username: UsernameSchema,
  displayName: DisplayNameSchema,
  email: EmailSchema.optional().nullable(),
  password: PasswordSchema,
  role: RoleSchema.optional(),
});

/** Map the last-admin guard to a stable, UI-translatable error code. */
function rethrowKnown(err: unknown): never {
  if (err instanceof LastAdminError) throw new Error("last_admin");
  throw err;
}

const UpdateProfileSchema = z.object({
  username: UsernameSchema.optional(),
  displayName: DisplayNameSchema.optional(),
  email: EmailSchema.optional().nullable(),
});

const ResetPasswordSchema = z.object({
  newPassword: PasswordSchema,
});

export async function listUsersAction() {
  await requireCan("manage", "User");
  return listUsers();
}

export async function loadUserAction(id: string) {
  await requireCan("manage", "User");
  return loadUserById(id);
}

export async function createLocalUserAction(input: unknown) {
  await requireCan("manage", "User");
  const parsed = CreateLocalSchema.parse(input);
  return withAudit(
    {
      action: "admin.user.create",
      targetType: "user",
      params: {
        username: parsed.username,
        displayName: parsed.displayName,
        email: parsed.email ?? null,
        role: parsed.role ?? "admin",
      },
    },
    async () => {
      try {
        const created = await createLocalUser({
          username: parsed.username,
          displayName: parsed.displayName,
          email: parsed.email ?? null,
          password: parsed.password,
          role: parsed.role,
        });
        revalidatePath("/users");
        return created;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("user_username_unique") || msg.includes("23505")) {
          throw new Error("username_taken");
        }
        throw err;
      }
    },
  );
}

export async function updateUserProfileAction(id: string, input: unknown) {
  await requireCan("manage", "User");
  const parsed = UpdateProfileSchema.parse(input);
  return withAudit(
    {
      action: "admin.user.update",
      targetType: "user",
      targetId: id,
      params: parsed,
    },
    async () => {
      try {
        const updated = await renameUser(id, parsed);
        if (!updated) throw new Error("not_found");
        revalidatePath("/users");
        revalidatePath(`/users/${id}`);
        return updated;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("user_username_unique") || msg.includes("23505")) {
          throw new Error("username_taken");
        }
        throw err;
      }
    },
  );
}

export async function resetUserPasswordAction(id: string, input: unknown) {
  await requireCan("manage", "User");
  const parsed = ResetPasswordSchema.parse(input);
  return withAudit(
    {
      action: "admin.user.reset_password",
      targetType: "user",
      targetId: id,
      params: { id },
    },
    async () => {
      const updated = await setUserPassword(id, parsed.newPassword, { clearMustChange: false });
      if (!updated) throw new Error("idp_row_read_only");
      revalidatePath(`/users/${id}`);
      return updated;
    },
  );
}

export async function setUserRoleAction(id: string, input: unknown) {
  await requireCan("manage", "User");
  const role = RoleSchema.parse(input);
  return withAudit(
    {
      action: "admin.user.set_role",
      targetType: "user",
      targetId: id,
      params: { id, role },
    },
    async () => {
      try {
        const updated = await setUserRole(id, role);
        if (!updated) throw new Error("not_found");
        revalidatePath("/users");
        revalidatePath(`/users/${id}`);
        return updated;
      } catch (err) {
        rethrowKnown(err);
      }
    },
  );
}

export async function disableUserAction(id: string) {
  const me = await requireCan("manage", "User");
  if (me.id === id) throw new Error("disable_self_forbidden");
  return withAudit(
    {
      action: "admin.user.disable",
      targetType: "user",
      targetId: id,
      params: { id },
    },
    async () => {
      try {
        const updated = await disableUser(id);
        if (!updated) throw new Error("not_found");
        revalidatePath("/users");
        revalidatePath(`/users/${id}`);
        return updated;
      } catch (err) {
        rethrowKnown(err);
      }
    },
  );
}

export async function enableUserAction(id: string) {
  await requireCan("manage", "User");
  return withAudit(
    {
      action: "admin.user.enable",
      targetType: "user",
      targetId: id,
      params: { id },
    },
    async () => {
      const updated = await enableUser(id);
      if (!updated) throw new Error("not_found");
      revalidatePath("/users");
      revalidatePath(`/users/${id}`);
      return updated;
    },
  );
}

export async function deleteUserAction(id: string) {
  const me = await requireCan("manage", "User");
  if (me.id === id) throw new Error("delete_self_forbidden");
  return withAudit(
    {
      action: "admin.user.delete",
      targetType: "user",
      targetId: id,
      params: { id },
    },
    async () => {
      try {
        const ok = await deleteUser(id);
        revalidatePath("/users");
        return { found: ok };
      } catch (err) {
        rethrowKnown(err);
      }
    },
  );
}
