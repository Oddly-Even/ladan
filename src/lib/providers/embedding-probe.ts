/**
 * Same-weights probe for the standby-provider feature. Two credentials are
 * allowed to back the same `embedding_model` row ONLY if they serve the
 * exact same model: vectors in the `ce_*` tables are keyed by the model
 * row, so a lookalike with different weights silently corrupts retrieval.
 *
 * The probe embeds a few fixture strings through both credentials and
 * requires (a) identical dimension, (b) cosine similarity >=
 * `PROBE_MIN_SIMILARITY` for every string. The same weights behind two
 * hosts score ~1.0; quantization differences land around 0.995; a
 * different model collapses far below the bar.
 *
 * Deliberately NOT recorded in `usage_event` and not gated by cost caps:
 * it is an explicit operator verification of a handful of tokens.
 */
import { embedMany } from "ai";
import { embeddingModelForCredential } from "./ai-sdk-factory";
import { loadProviderCredential } from "./credentials";

/** Mixed-language fixtures so tokenizer quirks on either side surface. */
export const PROBE_TEXTS = [
  "Hur ansöker jag om bygglov för ett garage i kommunen?",
  "The library is open between 9 am and 7 pm on weekdays.",
  "Avgiften för barnomsorg beräknas utifrån hushållets inkomst.",
] as const;

export const PROBE_MIN_SIMILARITY = 0.99;

export type SameModelProbeResult = {
  pass: boolean;
  dimActive: number;
  dimStandby: number;
  /** Lowest per-text cosine similarity, or null when the dimensions differ. */
  minSimilarity: number | null;
};

/** Test seam: embed `texts` through the credential and return raw vectors. */
export type ProbeEmbedFn = (
  credentialId: string,
  modelName: string,
  texts: string[],
) => Promise<number[][]>;

export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

const defaultProbeEmbed: ProbeEmbedFn = async (credentialId, modelName, texts) => {
  const cred = await loadProviderCredential(credentialId);
  if (!cred) throw new Error(`provider_credential ${credentialId} not found`);
  const model = embeddingModelForCredential(cred, modelName);
  const { embeddings } = await embedMany({ model, values: texts });
  return embeddings;
};

/**
 * Each side embeds with its OWN wire id: the standby may publish the same
 * weights under a different model id (`standby_model_name`).
 */
export async function probeSameModel(
  activeCredentialId: string,
  standbyCredentialId: string,
  activeModelName: string,
  standbyModelName: string,
  embedTexts?: ProbeEmbedFn,
): Promise<SameModelProbeResult> {
  const embed = embedTexts ?? defaultProbeEmbed;
  const texts = [...PROBE_TEXTS];
  const [active, standby] = await Promise.all([
    embed(activeCredentialId, activeModelName, texts),
    embed(standbyCredentialId, standbyModelName, texts),
  ]);

  const dimActive = active[0]?.length ?? 0;
  const dimStandby = standby[0]?.length ?? 0;
  if (dimActive === 0 || dimStandby === 0 || dimActive !== dimStandby) {
    return { pass: false, dimActive, dimStandby, minSimilarity: null };
  }

  let minSimilarity = 1;
  for (let i = 0; i < texts.length; i++) {
    minSimilarity = Math.min(minSimilarity, cosineSimilarity(active[i]!, standby[i]!));
  }
  return {
    pass: minSimilarity >= PROBE_MIN_SIMILARITY,
    dimActive,
    dimStandby,
    minSimilarity,
  };
}
