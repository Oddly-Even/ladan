/**
 * Embed N chunk texts via the Vercel AI SDK. The actual model + provider is
 * resolved per CrawlRun (a Collection pins one EmbeddingModel; the model
 * references a ProviderCredential which we decrypt at call time).
 *
 * `passagePrefix` matters: e5, nomic-embed-text, Snowflake Arctic etc.
 * require a specific prefix on document text to score correctly. Without
 * it, retrieval quality silently collapses. Stored on `embedding_model`,
 * read at the call site, prepended to every chunk here.
 *
 * In tests, callers pass a custom `embeddingModel` (e.g., a
 * `tests/helpers/deterministic-embedder.ts` stub) so we never hit the wire.
 */
import { embedMany, type EmbeddingModel } from "ai";

export async function embedAll(
  texts: string[],
  model: EmbeddingModel,
  passagePrefix = "",
): Promise<number[][]> {
  if (texts.length === 0) return [];
  const values = passagePrefix ? texts.map((t) => `${passagePrefix}${t}`) : texts;
  const result = await embedMany({ model, values });
  return result.embeddings;
}
