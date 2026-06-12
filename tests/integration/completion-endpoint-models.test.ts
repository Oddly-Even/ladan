/**
 * Per-endpoint model selection (completion_endpoint.tool_completion_model_id /
 * transcription_model_id) — model configuration lives on the ENDPOINT; the
 * grant only scopes access. Verifies:
 *
 *   - create + update round-trip persists, replaces, and clears (null) both
 *     model fields;
 *   - on the endpoint's chat surface, a pinned transcription model surfaces
 *     the audio tools even when NO deployment default exists; without the pin
 *     they are absent;
 *   - the tool model falls back to the endpoint's chat model (a null tool
 *     model still surfaces qa/summarize);
 *   - the upload pipeline stamps the threaded model onto `uploaded_file` and
 *     accepts audio without an intake transcription model.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { completionModel, transcriptionModel, uploadedFile } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCompletionModel } from "@/lib/providers/completion-models";
import { createTranscriptionModel } from "@/lib/providers/transcription-models";
import {
  createCompletionEndpoint,
  loadCompletionEndpointBySlug,
  resolveCompletionEndpointBySlug,
  updateCompletionEndpointBySlug,
} from "@/lib/completion-endpoints/store";
import { buildEndpointChatToolSurface } from "@/lib/completion-endpoints/chat-runner";
import { provisionMcpFromTemplate } from "@/lib/mcp/provisioning";
import { performMcpUpload } from "@/lib/files/mcp-upload";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE completion_endpoint, mcp_server, api_key, api_key_collection, uploaded_file, collection, completion_model, transcription_model, embedding_model, embedding_cache, provider_credential RESTART IDENTITY CASCADE`,
  );
});

async function fixtures() {
  const cred = await createProviderCredential({
    kind: "openai-compatible",
    label: "endpoint-models-test",
    baseUrl: "https://llm.example/v1",
    apiKey: "sk-test-XXXX",
  });
  // The embedding default stays — the file workbench needs it.
  const embedding = await createEmbeddingModel({
    name: "ep-embed",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const chat = await createCompletionModel({
    name: "ep-chat",
    providerCredentialId: cred.id,
    modelName: "gpt-4o",
  });
  const toolChat = await createCompletionModel({
    name: "ep-tool-chat",
    providerCredentialId: cred.id,
    modelName: "gpt-4o-mini",
  });
  const transcription = await createTranscriptionModel({
    name: "ep-whisper",
    providerCredentialId: cred.id,
    modelName: "whisper-1",
  });
  // The first registered model of a kind auto-becomes the deployment default —
  // clear the flags so these tests genuinely exercise the no-default case.
  await db.update(completionModel).set({ isDefault: false });
  await db
    .update(transcriptionModel)
    .set({ isDefault: false })
    .where(eq(transcriptionModel.id, transcription.id));
  return { cred, embedding, chat, toolChat, transcription };
}

describe("completion-endpoint model selection", () => {
  it("create + update round-trip persists, replaces, and clears the model fields", async () => {
    const { chat, toolChat, transcription } = await fixtures();
    const created = await createCompletionEndpoint({
      slug: "models",
      name: "Models",
      completionModelId: chat.id,
      toolCompletionModelId: toolChat.id,
      transcriptionModelId: transcription.id,
    });
    expect(created.toolCompletionModelId).toBe(toolChat.id);
    expect(created.transcriptionModelId).toBe(transcription.id);

    // null clears back to same-as-chat / deployment default.
    await updateCompletionEndpointBySlug("models", {
      toolCompletionModelId: null,
      transcriptionModelId: null,
    });
    let row = await loadCompletionEndpointBySlug("models");
    expect(row?.toolCompletionModelId).toBeNull();
    expect(row?.transcriptionModelId).toBeNull();

    // Setting one axis leaves the other untouched (omit ⇒ keep).
    await updateCompletionEndpointBySlug("models", { transcriptionModelId: transcription.id });
    row = await loadCompletionEndpointBySlug("models");
    expect(row?.toolCompletionModelId).toBeNull();
    expect(row?.transcriptionModelId).toBe(transcription.id);
  });

  it("a pinned transcription model surfaces the audio tools with no deployment default; tool model falls back to the chat model", async () => {
    const { chat, transcription } = await fixtures();

    async function namesFor(slug: string): Promise<string[]> {
      const resolved = await resolveCompletionEndpointBySlug(slug);
      const surface = await buildEndpointChatToolSurface({
        grantId: resolved!.grantId,
        endpointModels: resolved!.row,
        sessionId: `test-${slug}`,
        locale: "en",
      });
      try {
        return Object.keys(surface.tools);
      } finally {
        await surface.closeAll();
      }
    }

    await createCompletionEndpoint({
      slug: "no-audio",
      name: "No audio",
      completionModelId: chat.id,
    });
    const without = await namesFor("no-audio");
    // Tool model null ⇒ falls back to the endpoint's chat model: the
    // synthesis tools are still there.
    expect(without).toContain("qa");
    expect(without).toContain("summarize");
    // No transcription pin + no deployment default ⇒ no audio tools.
    expect(without).not.toContain("transcribe");

    await createCompletionEndpoint({
      slug: "with-audio",
      name: "With audio",
      completionModelId: chat.id,
      transcriptionModelId: transcription.id,
    });
    const withPin = await namesFor("with-audio");
    expect(withPin).toContain("qa");
    expect(withPin).toContain("transcribe");
    expect(withPin).toContain("get_transcript");
    expect(withPin).toContain("transcription_status");
    expect(withPin).toContain("audio_metadata");
  });

  it("the upload pipeline stamps the threaded model and accepts audio without an intake model", async () => {
    const { embedding, chat, transcription } = await fixtures();
    const server = await provisionMcpFromTemplate({
      slug: "ep-upload",
      name: "ep-upload",
      templateId: "file-workbench",
      parameterValues: {
        embedding_model_id: embedding.id,
        completion_model_id: chat.id,
      },
    });

    const audio = new File([new Uint8Array([1, 2, 3, 4])], "clip.mp3", { type: "audio/mpeg" });

    // Without a threaded model the intake has no transcription model
    // (no deployment default) → audio is rejected.
    await expect(performMcpUpload(server.slug, "sess-ep", audio)).rejects.toMatchObject({
      status: 415,
    });

    // With the model the materialized ingest tool threads through (endpoint
    // pin or server parameter) the upload is accepted and stamped.
    const uploaded = await performMcpUpload(server.slug, "sess-ep", audio, {
      transcriptionModelId: transcription.id,
    });
    const uuid = uploaded.file_id.split("#").pop()!;
    const [row] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, uuid)).limit(1);
    expect(row?.transcriptionModelId).toBe(transcription.id);
  });
});
