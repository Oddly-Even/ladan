"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import {
  createLocalUserCommand,
  CreateLocalUserSchema,
  deleteUserCommand,
  disableUserCommand,
  enableUserCommand,
  listUsersCommand,
  loadUserCommand,
  resetUserPasswordCommand,
  ResetPasswordSchema,
  RoleSchema,
  setUserDomainsCommand,
  SetUserDomainsSchema,
  setUserRoleCommand,
  updateUserProfileCommand,
  UpdateUserProfileSchema,
} from "@/lib/commands/users";
import { runBulk, type BulkResult } from "@/lib/commands/bulk";

export async function listUsersAction() {
  return listUsersCommand(await authzFromSession());
}

export async function loadUserAction(id: string) {
  return loadUserCommand(await authzFromSession(), id);
}

export async function createLocalUserAction(input: unknown) {
  const created = await createLocalUserCommand(
    await authzFromSession(),
    CreateLocalUserSchema.parse(input),
  );
  revalidatePath("/users");
  return created;
}

export async function updateUserProfileAction(id: string, input: unknown) {
  const updated = await updateUserProfileCommand(
    await authzFromSession(),
    id,
    UpdateUserProfileSchema.parse(input),
  );
  revalidatePath("/users");
  revalidatePath(`/users/${id}`);
  return updated;
}

export async function resetUserPasswordAction(id: string, input: unknown) {
  const updated = await resetUserPasswordCommand(
    await authzFromSession(),
    id,
    ResetPasswordSchema.parse(input),
  );
  revalidatePath(`/users/${id}`);
  return updated;
}

export async function setUserRoleAction(id: string, input: unknown) {
  const updated = await setUserRoleCommand(await authzFromSession(), id, RoleSchema.parse(input));
  revalidatePath("/users");
  revalidatePath(`/users/${id}`);
  return updated;
}

export async function setUserDomainsAction(id: string, input: unknown) {
  const keys = await setUserDomainsCommand(
    await authzFromSession(),
    id,
    SetUserDomainsSchema.parse(input),
  );
  revalidatePath("/users");
  revalidatePath(`/users/${id}`);
  return keys;
}

export async function disableUserAction(id: string) {
  const updated = await disableUserCommand(await authzFromSession(), id);
  revalidatePath("/users");
  revalidatePath(`/users/${id}`);
  return updated;
}

export async function enableUserAction(id: string) {
  const updated = await enableUserCommand(await authzFromSession(), id);
  revalidatePath("/users");
  revalidatePath(`/users/${id}`);
  return updated;
}

export async function deleteUserAction(id: string) {
  const res = await deleteUserCommand(await authzFromSession(), id);
  revalidatePath("/users");
  return res;
}

/* Bulk actions — fan out over the single-item commands. Per-item guards (e.g.
   refusing to delete or disable the last admin / yourself) live in those
   commands and surface per-item in `failed`. */

export async function bulkDeleteUsersAction(ids: string[]): Promise<BulkResult> {
  const authz = await authzFromSession();
  authz.require("manage", "User");
  const result = await runBulk(ids, (id) => deleteUserCommand(authz, id));
  revalidatePath("/users");
  return result;
}

export async function bulkSetUsersDisabledAction(
  ids: string[],
  disabled: boolean,
): Promise<BulkResult> {
  const authz = await authzFromSession();
  authz.require("manage", "User");
  const result = await runBulk(ids, (id) =>
    disabled ? disableUserCommand(authz, id) : enableUserCommand(authz, id),
  );
  revalidatePath("/users");
  return result;
}
