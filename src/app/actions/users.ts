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
  setUserRoleCommand,
  updateUserProfileCommand,
  UpdateUserProfileSchema,
} from "@/lib/commands/users";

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
