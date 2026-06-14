/**
 * Server-side loader for the option lists `TemplateParameterForm` needs: the
 * registered models (per kind) and the collections. Shared by the create dialog
 * (Endpoints list) and the edit card (Endpoint detail), both admin-gated, so the
 * provider/collection reads are always permitted.
 */
import {
  listCompletionModelsAction,
  listEmbeddingModelsAction,
  listRerankModelsAction,
  listTranscriptionModelsAction,
} from "@/app/actions/providers";
import { listCollections } from "@/lib/providers/collections";
import { listApiKeys } from "@/lib/auth/api-keys";
import type { TemplateCollectionOption, TemplateModelOptions } from "./template-parameter-form";

/** A grant the operator can attach as an oauth-mode endpoint's backing scope. */
export type GrantOption = { id: string; name: string };

export async function loadTemplateFormOptions(): Promise<{
  modelOptions: TemplateModelOptions;
  collectionOptions: TemplateCollectionOption[];
  grantOptions: GrantOption[];
}> {
  const [completion, rerank, embedding, transcription, collections, grants] = await Promise.all([
    listCompletionModelsAction(),
    listRerankModelsAction(),
    listEmbeddingModelsAction(),
    listTranscriptionModelsAction(),
    listCollections(),
    listApiKeys(),
  ]);
  const opt = (rows: { id: string; name: string }[]) =>
    rows.map((m) => ({ id: m.id, label: m.name }));
  return {
    modelOptions: {
      completion: opt(completion),
      rerank: opt(rerank),
      embedding: opt(embedding),
      transcription: opt(transcription),
    },
    collectionOptions: collections.map((c) => ({ slug: c.slug, name: c.name })),
    grantOptions: grants
      .filter((g) => g.revokedAt === null)
      .map((g) => ({ id: g.id, name: g.name })),
  };
}
