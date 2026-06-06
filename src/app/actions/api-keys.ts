"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import {
  ApiKeyCreateSchema,
  ApiKeyScopeSchema,
  ApiKeyUpdateSchema,
  listApiKeysCommand,
  loadApiKeyCommand,
  revokeApiKeyCommand,
  rotateApiKeyCommand,
} from "@/lib/commands/api-keys";
import { stageWorkingDraftCommand } from "@/lib/commands/config-versions";
import { buildResolveCtx } from "@/lib/config-engine/ctx";
import type { ResolveCtx } from "@/lib/config-engine/resource-adapter";
import type { SpecApiKey } from "@/lib/config-engine/spec";
import { addApiKey, removeApiKey, updateApiKeyInSpec } from "@/lib/config-engine/transforms";

// API keys stage into the working draft (config is the sole writer). create /
// update (rename) / scope / delete edit the document; the bearer token is minted
// at promote and surfaced in /config's "new secrets" panel — never staged into
// the document. rotate / revoke are runtime actions and stay direct.

function serverSlugs(ctx: ResolveCtx, mcpServerIds: string[]): string[] {
  return mcpServerIds.map((id) => {
    const slug = ctx.mcpServerSlugById(id);
    if (!slug) throw new Error(`mcp server ${id} is not in the config document`);
    return slug;
  });
}

function collectionSlugs(ctx: ResolveCtx, collectionIds: string[] | undefined): string[] {
  return (collectionIds ?? []).map((id) => {
    const slug = ctx.collectionSlugById(id);
    if (!slug) throw new Error(`collection ${id} is not in the config document`);
    return slug;
  });
}

export async function listApiKeysAction() {
  return listApiKeysCommand(await authzFromSession());
}

export async function loadApiKeyAction(id: string) {
  return loadApiKeyCommand(await authzFromSession(), id);
}

export async function createApiKeyAction(input: unknown) {
  const parsed = ApiKeyCreateSchema.parse(input);
  const ctx = await buildResolveCtx();
  const entry: SpecApiKey = {
    name: parsed.name,
    scopeKind: parsed.scopeKind,
    mcpServers: parsed.scopeKind === "restricted" ? serverSlugs(ctx, parsed.mcpServerIds) : [],
    apiAccess: parsed.apiAccess,
    collections: collectionSlugs(ctx, parsed.collections),
    capabilities: parsed.capabilities ?? [],
    toolExposure: parsed.toolExposure ?? "flat",
    // tokenRef omitted — the bearer is minted at promote.
  };
  const res = await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    addApiKey(spec, entry),
  );
  revalidatePath("/", "layout");
  revalidatePath("/api-keys");
  return res;
}

export async function updateApiKeyAction(id: string, input: unknown) {
  const { name } = ApiKeyUpdateSchema.parse(input);
  const authz = await authzFromSession();
  const current = await loadApiKeyCommand(authz, id);
  if (!current) throw new Error(`api key ${id} not found`);
  const res = await stageWorkingDraftCommand(authz, (spec) =>
    name && name !== current.name ? updateApiKeyInSpec(spec, current.name, { name }) : spec,
  );
  revalidatePath("/", "layout");
  revalidatePath("/api-keys");
  revalidatePath(`/api-keys/${id}`);
  return res;
}

export async function setApiKeyScopeAction(id: string, input: unknown) {
  const parsed = ApiKeyScopeSchema.parse(input);
  const authz = await authzFromSession();
  const current = await loadApiKeyCommand(authz, id);
  if (!current) throw new Error(`api key ${id} not found`);
  const ctx = await buildResolveCtx();
  const patch: Partial<Omit<SpecApiKey, "name" | "tokenRef">> = {
    scopeKind: parsed.scopeKind,
    mcpServers: parsed.scopeKind === "restricted" ? serverSlugs(ctx, parsed.mcpServerIds) : [],
    apiAccess: parsed.apiAccess,
    collections: collectionSlugs(ctx, parsed.collections),
    capabilities: parsed.capabilities ?? [],
    toolExposure: parsed.toolExposure ?? "flat",
  };
  const res = await stageWorkingDraftCommand(authz, (spec) =>
    updateApiKeyInSpec(spec, current.name, patch),
  );
  revalidatePath("/", "layout");
  revalidatePath("/api-keys");
  revalidatePath(`/api-keys/${id}`);
  return res;
}

export async function rotateApiKeyAction(id: string) {
  const rotated = await rotateApiKeyCommand(await authzFromSession(), id);
  revalidatePath("/api-keys");
  revalidatePath(`/api-keys/${id}`);
  return rotated;
}

export async function revokeApiKeyAction(id: string) {
  const revoked = await revokeApiKeyCommand(await authzFromSession(), id);
  revalidatePath("/api-keys");
  revalidatePath(`/api-keys/${id}`);
  return revoked;
}

export async function deleteApiKeyAction(id: string) {
  const authz = await authzFromSession();
  const current = await loadApiKeyCommand(authz, id);
  if (!current) throw new Error(`api key ${id} not found`);
  const res = await stageWorkingDraftCommand(authz, (spec) => removeApiKey(spec, current.name));
  revalidatePath("/", "layout");
  revalidatePath("/api-keys");
  return res;
}
