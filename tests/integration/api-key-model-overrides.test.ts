/**
 * Per-grant model overrides (api_key.completion_model_id /
 * transcription_model_id) — configuration, not access. Verifies:
 *
 *   - command-level validation rejects unknown model ids with a friendly error;
 *   - create + scope round-trip persists, replaces, and clears (omit ⇒ null)
 *     the overrides, and `resolveApiKeyGrant` carries them (the column-select
 *     regression guard);
 *   - on the grant chat surface (the only consumer of the overrides), a grant
 *     override surfaces the gated tools even when NO deployment default exists
 *     (the audio-only-grant case);
 *   - the upload pipeline stamps the override model onto `uploaded_file` and
 *     accepts audio without an intake transcription model;
 *   - attenuation: a collection/capability-scoped minting key CAN set model
 *     overrides on a child (deliberately exempt from the creator ceiling).
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { completionModel, transcriptionModel, uploadedFile } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCompletionModel } from "@/lib/providers/completion-models";
import { createTranscriptionModel } from "@/lib/providers/transcription-models";
import {
  createApiKey,
  loadApiKeyWithScope,
  resolveApiKeyGrant,
  type ApiKeyModelOverrides,
} from "@/lib/auth/api-keys";
import { createMcpServerInstance } from "@/lib/mcp/server";
import {
  GRANT_CHAT_SERVER_ID,
  GRANT_CHAT_SLUG,
  grantChatToolResolver,
} from "@/lib/completion-endpoints/grant-tool-surface";
import { provisionMcpFromTemplate } from "@/lib/mcp/provisioning";
import { authzFromActor } from "@/lib/auth/authz-context";
import {
  ApiKeyCreateSchema,
  ApiKeyScopeSchema,
  createApiKeyCommand,
  setApiKeyScopeCommand,
} from "@/lib/commands/api-keys";
import { performMcpUpload } from "@/lib/files/mcp-upload";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

const DIM = 1536;
const operator = authzFromActor({ kind: "operator", userId: randomUUID(), role: "admin" });

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, api_key_collection, uploaded_file, collection, completion_model, transcription_model, embedding_model, embedding_cache, provider_credential RESTART IDENTITY CASCADE`,
  );
});

async function fixtures() {
  const cred = await createProviderCredential({
    kind: "openai-compatible",
    label: "override-test",
    baseUrl: "https://llm.example/v1",
    apiKey: "sk-test-XXXX",
  });
  const embedding = await createEmbeddingModel({
    name: "override-embed",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  // Deliberately NOT defaults — the override is the only way to reach them.
  const completion = await createCompletionModel({
    name: "override-chat",
    providerCredentialId: cred.id,
    modelName: "gpt-4o-mini",
  });
  const transcription = await createTranscriptionModel({
    name: "override-whisper",
    providerCredentialId: cred.id,
    modelName: "whisper-1",
  });
  // The first registered model of a kind auto-becomes the deployment default —
  // clear the flags so these tests genuinely exercise the no-default case.
  await db
    .update(completionModel)
    .set({ isDefault: false })
    .where(eq(completionModel.id, completion.id));
  await db
    .update(transcriptionModel)
    .set({ isDefault: false })
    .where(eq(transcriptionModel.id, transcription.id));
  return { cred, embedding, completion, transcription };
}

describe("api-key model overrides", () => {
  it("rejects unknown model ids with a friendly error before the FK", async () => {
    await expect(
      createApiKeyCommand(
        operator,
        ApiKeyCreateSchema.parse({ name: "bogus", completionModelId: randomUUID() }),
      ),
    ).rejects.toThrow(/completion model not found/);
    await expect(
      createApiKeyCommand(
        operator,
        ApiKeyCreateSchema.parse({ name: "bogus", transcriptionModelId: randomUUID() }),
      ),
    ).rejects.toThrow(/transcription model not found/);
  });

  it("create + scope round-trip persists, replaces, and clears the overrides", async () => {
    const { completion, transcription } = await fixtures();
    const created = await createApiKeyCommand(
      operator,
      ApiKeyCreateSchema.parse({
        name: "override-grant",
        completionModelId: completion.id,
        transcriptionModelId: transcription.id,
      }),
    );
    let row = await loadApiKeyWithScope(created.id);
    expect(row?.completionModelId).toBe(completion.id);
    expect(row?.transcriptionModelId).toBe(transcription.id);

    // The grant resolver (the request path) must carry them too — forgetting
    // the column select silently always-defaults.
    const grant = await resolveApiKeyGrant(created.id);
    expect(grant?.modelOverrides).toEqual({
      completionModelId: completion.id,
      transcriptionModelId: transcription.id,
    } satisfies ApiKeyModelOverrides);

    // Scope PATCH: omitting the fields clears back to the deployment default
    await setApiKeyScopeCommand(
      operator,
      created.id,
      ApiKeyScopeSchema.parse({ surfaces: ["mcp", "rest"] }),
    );
    row = await loadApiKeyWithScope(created.id);
    expect(row?.completionModelId).toBeNull();
    expect(row?.transcriptionModelId).toBeNull();

    // And setting just one pins exactly that one.
    await setApiKeyScopeCommand(
      operator,
      created.id,
      ApiKeyScopeSchema.parse({
        surfaces: ["mcp", "rest"],
        transcriptionModelId: transcription.id,
      }),
    );
    row = await loadApiKeyWithScope(created.id);
    expect(row?.completionModelId).toBeNull();
    expect(row?.transcriptionModelId).toBe(transcription.id);
  });

  it("on the grant chat surface: overrides surface the gated tools with no defaults", async () => {
    const { completion, transcription } = await fixtures();
    const key = await createApiKey({
      name: "override-wire",
      completionModelId: completion.id,
      transcriptionModelId: transcription.id,
    });

    async function namesWith(overrides: ApiKeyModelOverrides | null): Promise<string[]> {
      const instance = await createMcpServerInstance({
        mcpServerId: GRANT_CHAT_SERVER_ID,
        ctx: {
          mcpServerId: GRANT_CHAT_SERVER_ID,
          mcpServerSlug: GRANT_CHAT_SLUG,
          publicBaseUrl: "http://localhost:3001",
          caller: null,
        },
        access: {
          apiKeyId: key.id,
          identity: null,
          keyCeiling: { collectionIds: null, capabilities: null },
        },
        resolveTools: grantChatToolResolver(overrides),
      });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await instance.connect(serverTransport);
      const client = new Client({ name: "override-test", version: "1.0.0" });
      await client.connect(clientTransport);
      try {
        const tools = await client.listTools();
        return tools.tools.map((t) => t.name);
      } finally {
        await client.close();
      }
    }

    // No defaults registered + no override → the gated tools are absent.
    const without = await namesWith(null);
    expect(without).not.toContain("qa");
    expect(without).not.toContain("transcribe");

    const withOverrides = await namesWith((await resolveApiKeyGrant(key.id))!.modelOverrides);
    expect(withOverrides).toContain("qa");
    expect(withOverrides).toContain("summarize");
    expect(withOverrides).toContain("transcribe");
    expect(withOverrides).toContain("get_transcript");
    expect(withOverrides).toContain("transcription_status");
    expect(withOverrides).toContain("audio_metadata");
  });

  it("the upload pipeline stamps the override model and accepts audio without an intake model", async () => {
    const { embedding, completion, transcription } = await fixtures();
    const server = await provisionMcpFromTemplate({
      slug: "override-upload",
      name: "override-upload",
      templateId: "file-workbench",
      parameterValues: {
        embedding_model_id: embedding.id,
        completion_model_id: completion.id,
      },
    });

    const audio = new File([new Uint8Array([1, 2, 3, 4])], "clip.mp3", { type: "audio/mpeg" });

    // Without the override the intake has no transcription model
    // (no deployment default) → audio is rejected.
    await expect(performMcpUpload(server.slug, "sess-ovr", audio)).rejects.toMatchObject({
      status: 415,
    });

    // With the override (what the grant-materialized ingest tool threads
    // through) the upload is accepted and stamped with the override model.
    const uploaded = await performMcpUpload(server.slug, "sess-ovr", audio, {
      transcriptionModelId: transcription.id,
    });
    const uuid = uploaded.file_id.split("#").pop()!;
    const [row] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, uuid)).limit(1);
    expect(row?.transcriptionModelId).toBe(transcription.id);
  });

  it("a scoped minting key CAN set overrides on a child (exempt from attenuation)", async () => {
    const { completion, transcription } = await fixtures();
    // A minting key with a narrow capability ceiling — the attenuation rule
    // applies to surfaces/collections/capabilities, NOT to model overrides.
    const minter = await createApiKey({ name: "minter", capabilities: ["knowledge"] });
    const minterAuthz = authzFromActor({
      kind: "api-key",
      apiKeyId: minter.id,
      capabilities: ["knowledge"],
    });
    const child = await createApiKeyCommand(
      minterAuthz,
      ApiKeyCreateSchema.parse({
        name: "child",
        capabilities: ["knowledge"],
        completionModelId: completion.id,
        transcriptionModelId: transcription.id,
      }),
    );
    const row = await loadApiKeyWithScope(child.id);
    expect(row?.completionModelId).toBe(completion.id);
    expect(row?.transcriptionModelId).toBe(transcription.id);
  });
});
