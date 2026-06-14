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
import { UNSCOPED } from "@/lib/auth/domain-scope";
import type { TemplateCollectionOption, TemplateModelOptions } from "./template-parameter-form";

export async function loadTemplateFormOptions(): Promise<{
  modelOptions: TemplateModelOptions;
  collectionOptions: TemplateCollectionOption[];
}> {
  const [completion, rerank, embedding, transcription, collections] = await Promise.all([
    listCompletionModelsAction(),
    listRerankModelsAction(),
    listEmbeddingModelsAction(),
    listTranscriptionModelsAction(),
    listCollections(UNSCOPED),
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
  };
}
