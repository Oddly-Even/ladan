"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import {
  CompletionEndpointCreateSchema,
  CompletionEndpointUpdateSchema,
} from "@/lib/schemas/completion-endpoint";
import { listCompletionEndpointsCommand } from "@/lib/commands/completion-endpoints";
import { stageWorkingDraftCommand } from "@/lib/commands/config-versions";
import { buildResolveCtx } from "@/lib/config-engine/ctx";
import type { ResolveCtx } from "@/lib/config-engine/resource-adapter";
import type { ModelRef, SpecCompletionEndpoint } from "@/lib/config-engine/spec";
import {
  removeCompletionEndpoint,
  updateCompletionEndpointInSpec,
  upsertCompletionEndpoint,
} from "@/lib/config-engine/transforms";

// Completion endpoints stage into the working draft (config is the sole writer).
// A completion model is referenced by provider ref + wire name and attached MCP
// servers by slug, so the actions map the picked completionModelId → ModelRef and
// serverIds → slugs before staging. The Turnstile secret is never staged — secrets
// don't live in the document; it's supplied when the operator promotes in /config.

function resolveModel(ctx: ResolveCtx, completionModelId: string): ModelRef {
  const ref = ctx.completionModelRefById(completionModelId);
  if (!ref) throw new Error(`completion model ${completionModelId} is not in the config document`);
  return ref;
}

function resolveServers(ctx: ResolveCtx, serverIds: string[]): string[] {
  return serverIds.map((id) => {
    const slug = ctx.mcpServerSlugById(id);
    if (!slug) throw new Error(`mcp server ${id} is not in the config document`);
    return slug;
  });
}

export async function listCompletionEndpointsAction() {
  return listCompletionEndpointsCommand(await authzFromSession());
}

export async function createCompletionEndpointAction(input: unknown) {
  const {
    completionModelId,
    serverIds,
    turnstileSecret: _secret,
    ...base
  } = CompletionEndpointCreateSchema.parse(input);
  const ctx = await buildResolveCtx();
  const entry: SpecCompletionEndpoint = {
    ...base,
    completionModel: resolveModel(ctx, completionModelId),
    servers: resolveServers(ctx, serverIds),
    // turnstileSecretRef omitted — supplied at promote.
  };
  const res = await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    upsertCompletionEndpoint(spec, entry),
  );
  revalidatePath("/", "layout");
  revalidatePath("/completion-endpoints");
  return res;
}

export async function updateCompletionEndpointAction(slug: string, input: unknown) {
  const {
    completionModelId,
    serverIds,
    turnstileSecret: _secret,
    ...rest
  } = CompletionEndpointUpdateSchema.parse(input);
  const ctx = await buildResolveCtx();
  const patch: Partial<Omit<SpecCompletionEndpoint, "slug" | "turnstileSecretRef">> = {
    ...rest,
    ...(completionModelId ? { completionModel: resolveModel(ctx, completionModelId) } : {}),
    ...(serverIds ? { servers: resolveServers(ctx, serverIds) } : {}),
  };
  const res = await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    updateCompletionEndpointInSpec(spec, slug, patch),
  );
  revalidatePath("/", "layout");
  revalidatePath("/completion-endpoints");
  return res;
}

export async function deleteCompletionEndpointAction(slug: string) {
  const res = await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    removeCompletionEndpoint(spec, slug),
  );
  revalidatePath("/", "layout");
  revalidatePath("/completion-endpoints");
  return res;
}
