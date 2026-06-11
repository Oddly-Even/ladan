/**
 * Decrypt a `provider_credential` row and return an embedding-capable
 * `EmbeddingModelV3` from the Vercel AI SDK.
 *
 * `kind`:
 *  - "openai" → `@ai-sdk/openai`
 *  - "anthropic" → `@ai-sdk/anthropic` (no embedding support yet — kept for future chat use)
 *  - "openai-compatible" → `createOpenAI({ apiKey, baseURL })` — covers hosted vLLM, Ollama, LiteLLM-proxy
 *
 * The cleartext API key never leaves this function — it's decrypted, handed
 * to the SDK factory, and the resulting client closes over it. We don't
 * persist or log it anywhere.
 */
import { createOpenAI, openai as openaiDefault } from "@ai-sdk/openai";
import type { EmbeddingModelV3, TranscriptionModelV3 } from "@ai-sdk/provider";
import { decryptString } from "@/lib/crypto/encryption";
import { loadProviderCredential } from "./credentials";
import type { ProviderCredentialRow } from "./types";

export function embeddingModelForCredential(
  cred: ProviderCredentialRow,
  modelName: string,
): EmbeddingModelV3 {
  const apiKey = decryptString(cred.apiKeyEncrypted);

  switch (cred.kind) {
    case "openai": {
      // Use the explicit factory so we don't accidentally pick up env-var keys.
      const provider = createOpenAI({ apiKey });
      return provider.textEmbeddingModel(modelName);
    }
    case "openai-compatible": {
      if (!cred.baseUrl) {
        throw new Error(`provider_credential ${cred.id} is openai-compatible but has no baseUrl`);
      }
      const provider = createOpenAI({ apiKey, baseURL: cred.baseUrl });
      return provider.textEmbeddingModel(modelName);
    }
    case "anthropic": {
      throw new Error(
        "anthropic credentials cannot be used for embeddings; pick an OpenAI or openai-compatible provider",
      );
    }
  }
}

/**
 * Load + decrypt a credential by id and return a live embedder client.
 * The canonical default behind every embedding call site's injectable
 * `embeddingModelFactory` seam — provider standby/failover logic hooks in
 * here once instead of at each call site. Throws when the credential row
 * is gone (callers that must tolerate teardown use `resolveEmbeddingModel`,
 * which returns null instead).
 */
export async function embedderForCredentialId(
  credentialId: string,
  modelName: string,
): Promise<EmbeddingModelV3> {
  const cred = await loadProviderCredential(credentialId);
  if (!cred) throw new Error(`provider_credential ${credentialId} not found`);
  return embeddingModelForCredential(cred, modelName);
}

/**
 * Decrypt a `provider_credential` row and return a `TranscriptionModelV3`
 * (speech-to-text) from the Vercel AI SDK.
 *
 *  - "openai" → `createOpenAI({ apiKey }).transcription(modelName)`
 *  - "openai-compatible" → adds `baseURL` (KB-Whisper, self-hosted
 *    Whisper, LiteLLM-proxy — anything exposing `POST /audio/transcriptions`)
 *  - "anthropic" → throws (no transcription endpoint)
 */
export function transcriptionModelForCredential(
  cred: ProviderCredentialRow,
  modelName: string,
): TranscriptionModelV3 {
  const apiKey = decryptString(cred.apiKeyEncrypted);

  switch (cred.kind) {
    case "openai": {
      const provider = createOpenAI({ apiKey });
      return provider.transcription(modelName);
    }
    case "openai-compatible": {
      if (!cred.baseUrl) {
        throw new Error(`provider_credential ${cred.id} is openai-compatible but has no baseUrl`);
      }
      const provider = createOpenAI({ apiKey, baseURL: cred.baseUrl });
      return provider.transcription(modelName);
    }
    case "anthropic": {
      throw new Error(
        "anthropic credentials cannot be used for transcription; pick an OpenAI or openai-compatible provider",
      );
    }
  }
}

// Re-export for callers that just want the default OpenAI client (rare).
export { openaiDefault };
