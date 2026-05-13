/**
 * Text → chunks. Identical params to eneo's Python chunker
 * (`backend/src/intric/embedding_models/infrastructure/datastore.py:33-35`),
 * so a future backfill into our schema is a rehosting, not a re-embedding.
 * `RecursiveCharacterTextSplitter` is character-based — the 200/40 values
 * carry over byte-for-byte between Python and TypeScript.
 */
import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";

const splitter = new RecursiveCharacterTextSplitter({
  chunkSize: 200,
  chunkOverlap: 40,
});

export async function splitText(text: string): Promise<string[]> {
  if (!text.trim()) return [];
  return splitter.splitText(text);
}
