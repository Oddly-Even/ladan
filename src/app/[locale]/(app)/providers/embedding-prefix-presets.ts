/**
 * Known prefix conventions for embedding-model families.
 *
 * Some embedding models require passage and/or query prefixes — without
 * them retrieval quality silently collapses. The presets here cover the
 * major families; "custom" stays available for niche models with their
 * own conventions.
 *
 * Keep this list in sync with the `suggestPrefixes` heuristic in
 * `new-embedding-model-dialog.tsx` so the auto-suggest and the manual
 * picker agree.
 */
export type PrefixPreset = {
  id: string;
  label: string;
  /** Compact label for table badges (≤ 10 chars). Falls back to `label` if omitted. */
  shortLabel?: string;
  description: string;
  passagePrefix: string;
  queryPrefix: string;
};

export const PREFIX_PRESETS: PrefixPreset[] = [
  {
    id: "none",
    label: "None",
    description: "OpenAI text-embedding-3-*, most BGE models, Cohere.",
    passagePrefix: "",
    queryPrefix: "",
  },
  {
    id: "e5",
    label: "E5 / multilingual-E5",
    shortLabel: "E5",
    description: "intfloat/e5-* and multilingual-e5-* families. Passage and query both prefixed.",
    passagePrefix: "passage: ",
    queryPrefix: "query: ",
  },
  {
    id: "nomic",
    label: "Nomic Embed Text",
    shortLabel: "Nomic",
    description: "nomic-ai/nomic-embed-text-v1+ — different prefixes for passage and query.",
    passagePrefix: "search_document: ",
    queryPrefix: "search_query: ",
  },
  {
    id: "arctic",
    label: "Snowflake Arctic Embed",
    shortLabel: "Arctic",
    description:
      "Snowflake/snowflake-arctic-embed-* — query gets an instruction, passages are bare.",
    passagePrefix: "",
    queryPrefix: "Represent this sentence for searching relevant passages: ",
  },
  {
    id: "e5-instruct",
    label: "E5-instruct (multilingual)",
    shortLabel: "E5-instruct",
    description:
      "intfloat/multilingual-e5-large-instruct and siblings. Passages bare; query carries an instruction.",
    passagePrefix: "",
    queryPrefix: "Instruct: Given a question, retrieve relevant passages\nQuery: ",
  },
  {
    id: "qwen3-instruct",
    label: "Qwen3-Embedding (instruct)",
    shortLabel: "Qwen3",
    description: "Qwen/Qwen3-Embedding-* family. Same instruct convention as e5-instruct.",
    passagePrefix: "",
    queryPrefix: "Instruct: Given a question, retrieve relevant passages\nQuery: ",
  },
];

export const CUSTOM_PREFIX_ID = "custom";

/**
 * Match a stored (passagePrefix, queryPrefix) pair to a known preset.
 * Returns `null` if both are empty (= "none" preset), the matching preset
 * id, or `CUSTOM_PREFIX_ID` when the values don't match any known family.
 */
export function matchPrefixPreset(passagePrefix: string, queryPrefix: string): string {
  for (const p of PREFIX_PRESETS) {
    if (p.passagePrefix === passagePrefix && p.queryPrefix === queryPrefix) {
      return p.id;
    }
  }
  return CUSTOM_PREFIX_ID;
}
