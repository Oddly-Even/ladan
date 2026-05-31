"use server";

import { revalidatePath } from "next/cache";
import { z } from "@/lib/openapi/zod";
import { requireCan } from "@/lib/auth/authz";
import { withAudit } from "@/lib/audit/audited";
import {
  createApiKey,
  deleteApiKey,
  listApiKeys,
  loadApiKeyWithScope,
  revokeApiKey,
  rotateApiKey,
  setApiKeyScope,
  updateApiKey,
} from "@/lib/auth/api-keys";

const NameSchema = z.string().min(1).max(120);

const CreateInputSchema = z.discriminatedUnion("scopeKind", [
  z.object({
    name: NameSchema,
    scopeKind: z.literal("all"),
    apiAccess: z.boolean(),
  }),
  z.object({
    name: NameSchema,
    scopeKind: z.literal("restricted"),
    mcpServerIds: z.array(z.string().uuid()).min(1),
    apiAccess: z.boolean(),
  }),
]);

const UpdateInputSchema = z.object({
  name: NameSchema.optional(),
});

const ScopeInputSchema = z.discriminatedUnion("scopeKind", [
  z.object({ scopeKind: z.literal("all"), apiAccess: z.boolean() }),
  z.object({
    scopeKind: z.literal("restricted"),
    mcpServerIds: z.array(z.string().uuid()).min(1),
    apiAccess: z.boolean(),
  }),
]);

export async function listApiKeysAction() {
  await requireCan("manage", "ApiKey");
  return listApiKeys();
}

export async function loadApiKeyAction(id: string) {
  await requireCan("manage", "ApiKey");
  return loadApiKeyWithScope(id);
}

export async function createApiKeyAction(input: unknown) {
  await requireCan("manage", "ApiKey");
  const parsed = CreateInputSchema.parse(input);
  return withAudit(
    {
      action: "admin.api_key.create",
      targetType: "api_key",
      params: {
        name: parsed.name,
        scopeKind: parsed.scopeKind,
        apiAccess: parsed.apiAccess,
        ...(parsed.scopeKind === "restricted" ? { mcpServerIds: parsed.mcpServerIds } : {}),
      },
    },
    async () => {
      const created = await createApiKey(
        parsed.scopeKind === "restricted"
          ? {
              name: parsed.name,
              scopeKind: "restricted",
              mcpServerIds: parsed.mcpServerIds,
              apiAccess: parsed.apiAccess,
            }
          : { name: parsed.name, scopeKind: "all", apiAccess: parsed.apiAccess },
      );
      revalidatePath("/api-keys");
      return created;
    },
  );
}

export async function updateApiKeyAction(id: string, input: unknown) {
  await requireCan("manage", "ApiKey");
  const parsed = UpdateInputSchema.parse(input);
  return withAudit(
    {
      action: "admin.api_key.update",
      targetType: "api_key",
      targetId: id,
      params: parsed,
    },
    async () => {
      const updated = await updateApiKey(id, parsed);
      if (!updated) throw new Error(`api_key ${id} not found`);
      revalidatePath("/api-keys");
      revalidatePath(`/api-keys/${id}`);
      return updated;
    },
  );
}

export async function setApiKeyScopeAction(id: string, input: unknown) {
  await requireCan("manage", "ApiKey");
  const parsed = ScopeInputSchema.parse(input);
  return withAudit(
    {
      action: "admin.api_key.set_scope",
      targetType: "api_key",
      targetId: id,
      params: parsed,
    },
    async () => {
      const updated = await setApiKeyScope(id, {
        scopeKind: parsed.scopeKind,
        mcpServerIds: parsed.scopeKind === "restricted" ? parsed.mcpServerIds : [],
        apiAccess: parsed.apiAccess,
      });
      if (!updated) throw new Error(`api_key ${id} not found`);
      revalidatePath("/api-keys");
      revalidatePath(`/api-keys/${id}`);
      return updated;
    },
  );
}

export async function rotateApiKeyAction(id: string) {
  await requireCan("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.rotate",
      targetType: "api_key",
      targetId: id,
      params: { id },
    },
    async () => {
      const rotated = await rotateApiKey(id);
      if (!rotated) throw new Error(`api_key ${id} not found`);
      revalidatePath("/api-keys");
      revalidatePath(`/api-keys/${id}`);
      return rotated;
    },
  );
}

export async function revokeApiKeyAction(id: string) {
  await requireCan("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.revoke",
      targetType: "api_key",
      targetId: id,
      params: { id },
    },
    async () => {
      const revoked = await revokeApiKey(id);
      if (!revoked) throw new Error(`api_key ${id} not found or already revoked`);
      revalidatePath("/api-keys");
      revalidatePath(`/api-keys/${id}`);
      return revoked;
    },
  );
}

export async function deleteApiKeyAction(id: string) {
  await requireCan("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.delete",
      targetType: "api_key",
      targetId: id,
      params: { id },
    },
    async () => {
      const ok = await deleteApiKey(id);
      revalidatePath("/api-keys");
      return { found: ok };
    },
  );
}
