/**
 * Text → chunks. Token-aware splitting via tiktoken (cl100k_base, the
 * tokenizer that ships with GPT-4 / text-embedding-3-*) — chunk sizes are
 * in **tokens**, not characters, so the boundary between chunks is
 * semantically meaningful across languages.
 *
 * Per-model configuration: every `embedding_model` row carries its own
 * `chunkSize` + `chunkOverlap`. The crawler reads the Collection's
 * pinned model and passes those into `splitText`. Default is 512 tokens
 * with 64 token (~12%) overlap — a reasonable starting point for
 * text-embedding-3-small, nomic-embed-text, and BGE-style models.
 *
 * Trade-off vs. character-based splitting (eneo's choice):
 *   - Pros: equal semantic-density across languages, accurate context
 *     budgeting per embedding call, larger chunks → richer retrieval.
 *   - Cons: chunk boundaries differ from eneo's. We deliberately diverge
 *     here — improving retrieval quality outweighs portability for this
 *     standalone service.
 *
 * Note on splitter choice: `@langchain/textsplitters` (JS) ships
 * `TokenTextSplitter` (pure token-count splits) and
 * `RecursiveCharacterTextSplitter` (structure-aware char-count splits),
 * but not the Python equivalent of `RecursiveCharacterTextSplitter
 * .from_tiktoken_encoder()` (token-count + structure-aware combined). We
 * use `TokenTextSplitter` for accurate token sizing; markdown's natural
 * structure (the extraction pass produces it) gives the splitter useful
 * boundary signals via paragraph breaks.
 */
import { TokenTextSplitter } from "@langchain/textsplitters";

export type ChunkingOptions = {
  /** Target tokens per chunk. tiktoken cl100k_base. */
  chunkSize: number;
  /** Overlap in tokens between adjacent chunks. */
  chunkOverlap: number;
};

export async function splitText(
  text: string,
  opts: ChunkingOptions,
): Promise<string[]> {
  if (!text.trim()) return [];
  const splitter = new TokenTextSplitter({
    encodingName: "cl100k_base",
    chunkSize: opts.chunkSize,
    chunkOverlap: opts.chunkOverlap,
  });
  return splitter.splitText(text);
}
