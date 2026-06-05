/**
 * Collections adapter — the reference implementation the other adapters mirror.
 * Natural key = slug. Only `name` is updatable; `embeddingModel` is immutable
 * (changing it is a plan error, matching `CollectionUpdateSchema`). A collection
 * with `mcpExposure` provisions a paired knowledge server inside the create
 * command (atomic); export does not reconstruct `mcpExposure`, so the paired
 * server round-trips as a standalone template mcp server instead.
 */
import {
  createCollectionCommand,
  deleteCollectionCommand,
  listCollectionsCommand,
  updateCollectionCommand,
} from "@/lib/commands/collections";
import type { CollectionPublic } from "@/lib/providers/collections";
import type { ResourceAdapter } from "../resource-adapter";
import type { SpecCollection } from "../spec";

export const collectionsAdapter: ResourceAdapter<SpecCollection, CollectionPublic> = {
  type: "collections",
  label: "collection",

  specKey: (s) => s.slug,
  actualKey: (a) => a.slug,

  list: (authz) => listCollectionsCommand(authz),

  refs: (s) =>
    s.embeddingModel && s.embeddingModel !== "default"
      ? [
          {
            type: "embeddingModels" as const,
            key: `${s.embeddingModel.provider.kind} ${s.embeddingModel.provider.label} ${s.embeddingModel.modelName}`,
          },
        ]
      : [],

  fromDb: (a, ctx) => ({
    slug: a.slug,
    name: a.name,
    embeddingModel: ctx.embeddingModelRefById(a.embeddingModelId) ?? "default",
  }),

  diff: (s, a, ctx) => {
    const wantEmbeddingId =
      s.embeddingModel && s.embeddingModel !== "default"
        ? ctx.embeddingModelIdByRef(s.embeddingModel)
        : undefined;
    if (wantEmbeddingId && wantEmbeddingId !== a.embeddingModelId) {
      throw new Error(
        `collection ${a.slug}: embeddingModel is immutable — register a new model and migrate`,
      );
    }
    return s.name !== a.name ? ["name"] : [];
  },

  create: async (authz, s, ctx) => {
    const embeddingModelId =
      s.embeddingModel && s.embeddingModel !== "default"
        ? ctx.embeddingModelIdByRef(s.embeddingModel)
        : undefined;
    const result = await createCollectionCommand(authz, {
      slug: s.slug,
      name: s.name,
      ...(embeddingModelId ? { embeddingModelId } : {}),
      ...(s.mcpExposure ? { mcpExposure: s.mcpExposure } : {}),
    });
    return result.collection;
  },

  update: (authz, s, a) => updateCollectionCommand(authz, a.slug, { name: s.name }),

  delete: async (authz, a) => {
    await deleteCollectionCommand(authz, a.slug);
  },

  isExternallyManaged: (a) => a.externallyManaged,
};
