/**
 * User commands — shared controller for `src/app/actions/users.ts` and the
 * management MCP tools. Commands take already-validated input. The
 * self-disable / self-delete guard keys off the operator's `actorRef`; an
 * api-key actor has no "self" so the guard is inert for it.
 */
import { z } from "@/lib/openapi/zod";
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import { USER_ROLES, type UserRole } from "@/lib/auth/rbac";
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
import { listUserDomainKeys, setUserDomains } from "@/lib/auth/user-domains";
import { actorFields } from "./audit";

const UsernameSchema = z.string().min(1).max(120);
const DisplayNameSchema = z.string().min(1).max(200);
const EmailSchema = z.string().email().max(200);
const PasswordSchema = z.string().min(12).max(256);
export const RoleSchema = z.enum(USER_ROLES);

export const CreateLocalUserShape = {
  username: UsernameSchema,
  displayName: DisplayNameSchema,
  email: EmailSchema.optional().nullable(),
  password: PasswordSchema,
  role: RoleSchema.optional(),
};
export const CreateLocalUserSchema = z.object(CreateLocalUserShape);
export type CreateLocalUserInput = z.infer<typeof CreateLocalUserSchema>;

export const UpdateUserProfileShape = {
  username: UsernameSchema.optional(),
  displayName: DisplayNameSchema.optional(),
  email: EmailSchema.optional().nullable(),
};
export const UpdateUserProfileSchema = z.object(UpdateUserProfileShape);
export type UpdateUserProfileInput = z.infer<typeof UpdateUserProfileSchema>;

export const ResetPasswordShape = { newPassword: PasswordSchema };
export const ResetPasswordSchema = z.object(ResetPasswordShape);
export type ResetPasswordInput = z.infer<typeof ResetPasswordSchema>;

export const SetUserDomainsShape = {
  domainKeys: z
    .array(z.string().min(1).max(80))
    .max(64)
    .describe("Operator domains (`dept:*` collection tags) this user administers."),
};
export const SetUserDomainsSchema = z.object(SetUserDomainsShape);
export type SetUserDomainsInput = z.infer<typeof SetUserDomainsSchema>;

/** Map the last-admin guard to a stable, UI-translatable error code. */
function rethrowKnown(err: unknown): never {
  if (err instanceof LastAdminError) throw new Error("last_admin");
  throw err;
}

function rethrowTakenUsername(err: unknown): never {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes("user_username_unique") || msg.includes("23505")) {
    throw new Error("username_taken");
  }
  throw err;
}

/** The operator's own user id, or null for non-operator actors. */
function selfId(authz: AuthzContext): string | null {
  return authz.actorKind === "operator" ? authz.actorRef : null;
}

export function listUsersCommand(authz: AuthzContext) {
  authz.require("manage", "User");
  return listUsers();
}

export function loadUserCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "User");
  return loadUserById(id);
}

export function createLocalUserCommand(authz: AuthzContext, input: CreateLocalUserInput) {
  authz.require("manage", "User");
  return withAudit(
    {
      action: "admin.user.create",
      ...actorFields(authz),
      targetType: "user",
      params: {
        username: input.username,
        displayName: input.displayName,
        email: input.email ?? null,
        role: input.role ?? "admin",
      },
    },
    async () => {
      try {
        return await createLocalUser({
          username: input.username,
          displayName: input.displayName,
          email: input.email ?? null,
          password: input.password,
          role: input.role,
        });
      } catch (err) {
        rethrowTakenUsername(err);
      }
    },
  );
}

export function updateUserProfileCommand(
  authz: AuthzContext,
  id: string,
  input: UpdateUserProfileInput,
) {
  authz.require("manage", "User");
  return withAudit(
    {
      action: "admin.user.update",
      ...actorFields(authz),
      targetType: "user",
      targetId: id,
      params: input,
    },
    async () => {
      try {
        const updated = await renameUser(id, input);
        if (!updated) throw new Error("not_found");
        return updated;
      } catch (err) {
        rethrowTakenUsername(err);
      }
    },
  );
}

export function resetUserPasswordCommand(
  authz: AuthzContext,
  id: string,
  input: ResetPasswordInput,
) {
  authz.require("manage", "User");
  return withAudit(
    {
      action: "admin.user.reset_password",
      ...actorFields(authz),
      targetType: "user",
      targetId: id,
      params: { id },
    },
    async () => {
      const updated = await setUserPassword(id, input.newPassword, { clearMustChange: false });
      if (!updated) throw new Error("idp_row_read_only");
      return updated;
    },
  );
}

export function setUserRoleCommand(authz: AuthzContext, id: string, role: UserRole) {
  authz.require("manage", "User");
  return withAudit(
    {
      action: "admin.user.set_role",
      ...actorFields(authz),
      targetType: "user",
      targetId: id,
      params: { id, role },
    },
    async () => {
      try {
        const updated = await setUserRole(id, role);
        if (!updated) throw new Error("not_found");
        return updated;
      } catch (err) {
        rethrowKnown(err);
      }
    },
  );
}

/** Read an operator's domain memberships (`dept:*` keys). */
export function listUserDomainsCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "User");
  return listUserDomainKeys(id);
}

/**
 * Replace an operator's domains (the `scoped_editor` blast-radius set). Keys are
 * normalised to the `dept:*` namespace by the service.
 */
export function setUserDomainsCommand(authz: AuthzContext, id: string, input: SetUserDomainsInput) {
  authz.require("manage", "User");
  return withAudit(
    {
      action: "admin.user.update",
      ...actorFields(authz),
      targetType: "user",
      targetId: id,
      params: { subtype: "set-domains", domainKeys: input.domainKeys },
    },
    () => setUserDomains(id, input.domainKeys),
  );
}

export function disableUserCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "User");
  if (selfId(authz) === id) throw new Error("disable_self_forbidden");
  return withAudit(
    {
      action: "admin.user.disable",
      ...actorFields(authz),
      targetType: "user",
      targetId: id,
      params: { id },
    },
    async () => {
      try {
        const updated = await disableUser(id);
        if (!updated) throw new Error("not_found");
        return updated;
      } catch (err) {
        rethrowKnown(err);
      }
    },
  );
}

export function enableUserCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "User");
  return withAudit(
    {
      action: "admin.user.enable",
      ...actorFields(authz),
      targetType: "user",
      targetId: id,
      params: { id },
    },
    async () => {
      const updated = await enableUser(id);
      if (!updated) throw new Error("not_found");
      return updated;
    },
  );
}

export function deleteUserCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "User");
  if (selfId(authz) === id) throw new Error("delete_self_forbidden");
  return withAudit(
    {
      action: "admin.user.delete",
      ...actorFields(authz),
      targetType: "user",
      targetId: id,
      params: { id },
    },
    async () => {
      try {
        const ok = await deleteUser(id);
        return { found: ok };
      } catch (err) {
        rethrowKnown(err);
      }
    },
  );
}
