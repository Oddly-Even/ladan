"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import { CollectionCreateWithMcpSchema, CollectionUpdateSchema } from "@/lib/schemas/collection";
import { listCollectionsCommand } from "@/lib/commands/collections";
import { stageWorkingDraftCommand } from "@/lib/commands/config-versions";
import { buildResolveCtx } from "@/lib/config-engine/ctx";
import {
  removeCollection,
  updateCollectionInSpec,
  upsertCollection,
} from "@/lib/config-engine/transforms";
import type { SpecCollection } from "@/lib/config-engine/spec";

export async function listCollectionsAction() {
  return listCollectionsCommand(await authzFromSession());
}

// Create/edit/delete stage into the working draft (config is the sole writer);
// nothing takes effect until the draft is promoted. Revalidate the layout so the
// "review & promote" banner shows.
export async function createCollectionAction(input: unknown) {
  const parsed = CollectionCreateWithMcpSchema.parse(input);
  // Map the picked embedding model id → its portable ModelRef so the spec stays
  // id-free; omitted ⇒ the deployment default model ("default").
  const ctx = await buildResolveCtx();
  const embeddingModel = parsed.embeddingModelId
    ? ctx.embeddingModelRefById(parsed.embeddingModelId)
    : undefined;
  const entry: SpecCollection = {
    slug: parsed.slug,
    name: parsed.name,
    ...(embeddingModel ? { embeddingModel } : {}),
    ...(parsed.mcpExposure ? { mcpExposure: parsed.mcpExposure } : {}),
  };
  const res = await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    upsertCollection(spec, entry),
  );
  revalidatePath("/", "layout");
  return res;
}

export async function updateCollectionAction(slug: string, input: unknown) {
  const patch = CollectionUpdateSchema.parse(input);
  const res = await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    updateCollectionInSpec(spec, slug, patch),
  );
  revalidatePath("/", "layout");
  return res;
}

export async function deleteCollectionAction(slug: string) {
  const res = await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    removeCollection(spec, slug),
  );
  revalidatePath("/", "layout");
  return res;
}
