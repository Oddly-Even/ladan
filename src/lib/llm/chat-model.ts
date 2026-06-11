/**
 * Decrypt a `provider_credential` row and return a chat-capable
 * `LanguageModelV3` from the Vercel AI SDK. Sibling of
 * `embeddingModelForCredential` (`src/lib/providers/ai-sdk-factory.ts`).
 *
 * `kind`:
 *   - "openai"            → `@ai-sdk/openai`
 *   - "anthropic"         → `@ai-sdk/anthropic`
 *   - "openai-compatible" → `createOpenAI({ apiKey, baseURL })` — hosted vLLM, Ollama, LiteLLM-proxy, etc.
 *
 * Cleartext API keys never leave this function — the SDK client closes
 * over them; we don't log or persist.
 */
import { createOpenAI } from "@ai-sdk/openai";
import { createAnthropic } from "@ai-sdk/anthropic";
import type { LanguageModelV3 } from "@ai-sdk/provider";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { completionModel, providerCredential } from "@/lib/db/schema";
import { decryptString } from "@/lib/crypto/encryption";
import { loadProviderCredential } from "@/lib/providers/credentials";
import type { ProviderCredentialRow, ProviderKind } from "@/lib/providers/types";
import { assertCostCapAllows } from "@/lib/usage/cost-caps";
import { rowToCompletionPricing } from "@/lib/usage/pricing";
import type { ModelPricing } from "@/lib/usage/types";

export function chatModelForCredential(
  cred: ProviderCredentialRow,
  modelName: string,
): LanguageModelV3 {
  const apiKey = decryptString(cred.apiKeyEncrypted);

  switch (cred.kind) {
    case "openai": {
      return createOpenAI({ apiKey }).chat(modelName);
    }
    case "openai-compatible": {
      if (!cred.baseUrl) {
        throw new Error(`provider_credential ${cred.id} is openai-compatible but has no baseUrl`);
      }
      return createOpenAI({ apiKey, baseURL: cred.baseUrl }).chat(modelName);
    }
    case "anthropic": {
      return createAnthropic({ apiKey }).languageModel(modelName);
    }
  }
}

/**
 * Resolved completion-model pair: the (credentialId, wireModelName) tuple
 * a graph / tool needs to build a `LanguageModelV3`. Returned by
 * `resolveCompletionModel` so callers can hand it to either the real
 * factory or a test deps' `buildChatModel(credentialId, modelName)`.
 */
export type ResolvedCompletionModel = {
  /** Echoed from `completion_model.id` for logging / tracing. */
  completionModelId: string;
  providerCredentialId: string;
  modelName: string;
  /** Provider kind copied from the joined credential row — needed by the usage recorder. */
  providerKind: ProviderKind;
  /** Operator-entered pricing in the model's native currency, or null when unpriced. */
  pricing: ModelPricing;
};

export async function resolveCompletionModel(
  completionModelId: string,
): Promise<ResolvedCompletionModel> {
  // Every completion call site resolves its model here, so this is the one
  // pre-flight choke point for the rolling 30-day completion cost cap.
  await assertCostCapAllows("completion");

  // Join against provider_credential to surface `kind` (USD/SEK billing
  // requires the recorder to know whether this is OpenAI/Anthropic/etc.).
  const [row] = await db
    .select({
      id: completionModel.id,
      providerCredentialId: completionModel.providerCredentialId,
      modelName: completionModel.modelName,
      pricingCurrency: completionModel.pricingCurrency,
      inputPricePerMillion: completionModel.inputPricePerMillion,
      outputPricePerMillion: completionModel.outputPricePerMillion,
      cachedInputPricePerMillion: completionModel.cachedInputPricePerMillion,
      providerKind: providerCredential.kind,
    })
    .from(completionModel)
    .innerJoin(providerCredential, eq(providerCredential.id, completionModel.providerCredentialId))
    .where(eq(completionModel.id, completionModelId))
    .limit(1);
  if (!row) {
    throw new Error(`completion_model ${completionModelId} not found`);
  }
  return {
    completionModelId: row.id,
    providerCredentialId: row.providerCredentialId,
    modelName: row.modelName,
    providerKind: row.providerKind,
    pricing: rowToCompletionPricing(row),
  };
}

export async function chatModelForCompletionModelId(
  completionModelId: string,
): Promise<LanguageModelV3> {
  const resolved = await resolveCompletionModel(completionModelId);
  const cred = await loadProviderCredential(resolved.providerCredentialId);
  if (!cred) {
    throw new Error(`provider_credential ${resolved.providerCredentialId} not found`);
  }
  return chatModelForCredential(cred, resolved.modelName);
}
