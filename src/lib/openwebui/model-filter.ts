/**
 * Heuristic "is this a chat model?" filter for OpenWebUI's base-model list.
 *
 * OpenWebUI's `/api/v1/models/base` returns every model the connected providers
 * expose — chat, embedding, audio (Whisper), and image generators — with no
 * reliable field marking the kind (the objects are pass-through provider shapes;
 * see `client.ts`). The base-model pickers (grant-provisioning "create model",
 * the pairing wizard) only ever want a chat/completion model as the underlying
 * base, so we exclude the obvious non-chat families by id/name pattern.
 *
 * This is best-effort by design: it filters the UI pickers, while the MCP
 * `list_base_models` op stays unfiltered as the admin escape hatch for binding a
 * non-chat base on purpose. If OpenWebUI ever exposes a stable capability/type
 * field on this endpoint, prefer it here and keep the denylist as the fallback.
 */
import type { OpenWebUiModel } from "./client";

/**
 * Well-known non-chat model families, matched against the lowercased `id` + `name`.
 * Covers embedding (`e5`, `bge`, `gte`, `*embed*`, `nomic-embed`), audio
 * (`whisper`, `tts`, speech-to-text), image generation (`flux`, `sdxl`, stable
 * diffusion, `dall-e`, `*image*`), reranking, and object detection (`yolo`).
 */
const NON_CHAT_MODEL =
  /(?:whisper|embedding|embed|rerank|\b(?:e5|bge|gte|clip|yolo)\b|image|flux|sdxl|stable[-_ ]?diffusion|dall[-_]?e|\btts\b|text[-_ ]?to[-_ ]?speech|speech[-_ ]?to[-_ ]?text)/i;

/** True when the base model looks like a chat/completion model (not embed/audio/image). */
export function isChatBaseModel(model: OpenWebUiModel): boolean {
  const haystack = `${model.id} ${typeof model.name === "string" ? model.name : ""}`;
  return !NON_CHAT_MODEL.test(haystack);
}
