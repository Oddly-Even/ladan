/**
 * Text → chunks. Structure-aware splitting via `MarkdownTextSplitter`:
 * the recursive separator hierarchy is `\n## `, `\n### `, `\n#### `, …,
 * fenced-code closers, horizontal rules, then paragraph/line/space
 * fallbacks. So a chunk break prefers a heading boundary, falls to a
 * paragraph break, and only cuts mid-line as a last resort. The previous
 * pure-token splitter cut sections mid-list, which destroyed coherence
 * (and entity-anchor retrievability — see the `chunkHeaderLabel` prefix
 * added in `process-run.ts`).
 *
 * Per-model configuration: every `embedding_model` row carries its own
 * `chunkSize` + `chunkOverlap`. The crawler reads the Collection's pinned
 * model and passes those into `splitText`. Default is 512 (chunkSize) +
 * 64 (chunkOverlap). The DB columns were originally sized in cl100k
 * **tokens**; the markdown splitter operates on **characters**. We scale
 * by `TOKENS_TO_CHARS_RATIO` at the splitter boundary so existing rows
 * produce chunks of roughly the same size they did under the token
 * splitter (≈3 chars per token for Swedish text on cl100k). Schema rename
 * is deferred — invisible runtime scaling is enough for now.
 *
 * Trade-off vs. precise token-counting: chunk sizes are now approximate
 * in token terms. For embedding-call budgeting (where the limit is in
 * tokens), this means we may pack slightly more or less per call. The
 * deltas are small enough that the retrieval-quality win from structure
 * awareness dominates.
 *
 * Note: tiktoken via `TokenTextSplitter` previously also produced
 * UTF-8-correct char counts but obscured markdown structure. The Python
 * langchain equivalent (`RecursiveCharacterTextSplitter
 * .from_tiktoken_encoder()`) combines both; the JS package does not, and
 * structure-awareness matters more for our content.
 */
import { MarkdownTextSplitter } from "@langchain/textsplitters";
import { logger } from "@/lib/logger";

/**
 * Hard ceiling on chunks per document. Every chunk costs an embedding call,
 * a Tier-1 cache row, and Tier-2 vector rows per collection — an unbounded
 * document (a giant PDF extraction, a pathological push) would otherwise
 * monopolize the ingest worker and the embedding provider. At the default
 * 512-token chunks this ceiling corresponds to ~7.5M chars of text; past it
 * the tail is dropped and a warning logged.
 */
const MAX_CHUNKS_PER_DOCUMENT = 5_000;

/**
 * Empirical cl100k chars-per-token ratio for Swedish-dominant content
 * (Swedish municipal sites, intranet pages). English averages ~4; Swedish
 * tokenizes more aggressively → ~3. Used to convert the historical
 * token-denominated `chunk_size` column into the char budget the
 * markdown splitter expects.
 */
const TOKENS_TO_CHARS_RATIO = 3;

export type ChunkingOptions = {
  /** Target chunk size — interpreted as ~tokens via TOKENS_TO_CHARS_RATIO. */
  chunkSize: number;
  /** Overlap between adjacent chunks — same units as `chunkSize`. */
  chunkOverlap: number;
};

export async function splitText(text: string, opts: ChunkingOptions): Promise<string[]> {
  if (!text.trim()) return [];
  const splitter = new MarkdownTextSplitter({
    chunkSize: opts.chunkSize * TOKENS_TO_CHARS_RATIO,
    chunkOverlap: opts.chunkOverlap * TOKENS_TO_CHARS_RATIO,
  });
  const chunks = await splitter.splitText(text);
  if (chunks.length > MAX_CHUNKS_PER_DOCUMENT) {
    logger.warn(
      { chunks: chunks.length, kept: MAX_CHUNKS_PER_DOCUMENT, textChars: text.length },
      "document exceeds the per-document chunk ceiling — indexing the head, dropping the tail",
    );
    return chunks.slice(0, MAX_CHUNKS_PER_DOCUMENT);
  }
  return chunks;
}
