/**
 * Embed N chunk texts via the Vercel AI SDK. The actual model + provider is
 * resolved per CrawlRun (a Collection pins one EmbeddingModel; the model
 * references a ProviderCredential which we decrypt at call time).
 *
 * In tests, callers pass a custom `embeddingModel` (e.g., a
 * `tests/helpers/deterministic-embedder.ts` stub) so we never hit the wire.
 */
import { embedMany, type EmbeddingModel } from "ai";

export async function embedAll(
  texts: string[],
  model: EmbeddingModel,
): Promise<number[][]> {
  if (texts.length === 0) return [];
  const result = await embedMany({ model, values: texts });
  return result.embeddings;
}
