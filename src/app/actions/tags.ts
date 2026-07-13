"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession, requireCan } from "@/lib/auth/authz";
import {
  AddVocabularyEntrySchema,
  ApplyResourceTagsSchema,
  ApplyVocabularySchema,
  SuggestResourceTagsSchema,
  SuggestVocabularySchema,
} from "@/lib/schemas/tag-vocabulary";
import {
  addTagVocabularyEntryCommand,
  applyResourceTagsCommand,
  applyTagVocabularyCommand,
  deleteTagVocabularyCommand,
  suggestResourceTagsCommand,
  suggestTagVocabularyCommand,
} from "@/lib/commands/tags";

/**
 * The per-resource editor's quick-add list: approved vocabulary first, then any
 * other content tags already in use. Distinct by key. Lazily loaded when the
 * "Add tags" sidebar opens, so list rows don't thread options through props.
 */
export async function listContentTagOptionsAction(): Promise<{ key: string; label: string }[]> {
  await requireCan("read", "Tag");
  const { listVocabulary, tagUsageCounts } = await import("@/lib/tag-vocabulary");
  const [approved, usage] = await Promise.all([
    listVocabulary({ status: "approved" }),
    tagUsageCounts(),
  ]);
  const byKey = new Map<string, { key: string; label: string }>();
  for (const v of approved) byKey.set(v.key, { key: v.key, label: v.label });
  for (const u of usage) if (!byKey.has(u.key)) byKey.set(u.key, { key: u.key, label: u.label });
  return [...byKey.values()];
}

/** Read-only: propose a bounded canonical tag vocabulary. Mutates nothing. */
export async function suggestTagVocabularyAction(input: unknown) {
  await requireCan("manage", "Tag");
  return suggestTagVocabularyCommand(
    await authzFromSession(),
    SuggestVocabularySchema.parse(input),
  );
}

/** Hand-add one canonical tag straight into the approved vocabulary. */
export async function addTagVocabularyEntryAction(input: unknown) {
  const result = await addTagVocabularyEntryCommand(
    await authzFromSession(),
    AddVocabularyEntrySchema.parse(input),
  );
  revalidatePath("/tags");
  return result;
}

/** Approve vocabulary entries and/or merge off-vocabulary tags into canonical ones. */
export async function applyTagVocabularyAction(input: unknown) {
  const result = await applyTagVocabularyCommand(
    await authzFromSession(),
    ApplyVocabularySchema.parse(input),
  );
  revalidatePath("/tags");
  revalidatePath("/collections");
  revalidatePath("/sources");
  revalidatePath("/crawls");
  return result;
}

/** Delete vocabulary entries (candidate or approved). */
export async function deleteTagVocabularyAction(keys: string[]) {
  const result = await deleteTagVocabularyCommand(await authzFromSession(), keys);
  revalidatePath("/tags");
  return result;
}

/** Read-only: classify resources against the approved vocabulary. Mutates nothing. */
export async function suggestResourceTagsAction(input: unknown) {
  const parsed = SuggestResourceTagsSchema.parse(input);
  await requireCan("read", parsed.resourceType === "collection" ? "Collection" : "Source");
  return suggestResourceTagsCommand(await authzFromSession(), parsed);
}

/** Apply the operator-chosen approved tags to one resource. */
export async function applyResourceTagsAction(input: unknown) {
  const result = await applyResourceTagsCommand(
    await authzFromSession(),
    ApplyResourceTagsSchema.parse(input),
  );
  revalidatePath("/tags");
  revalidatePath("/collections");
  revalidatePath("/sources");
  revalidatePath("/crawls");
  return result;
}
