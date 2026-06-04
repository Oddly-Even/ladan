/**
 * audio-transcription template — integration coverage. Exercises the full
 * path: ingest an audio file → the audio extractor transcribes it → the
 * `uploaded_file` carries the time-coded transcript → the `transcribe` MCP
 * tool returns text + structured timings, and a per-minute `usage_event` is
 * recorded.
 *
 * The transcription network call is stubbed via dependency injection
 * (`transcribeOverride`), NOT `vi.mock` — this repo runs vitest with
 * `isolate: false`, so module mocks leak across files. Model resolution and
 * usage recording stay real so the cost path is genuinely covered.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  providerCredential,
  embeddingModel,
  completionModel,
  transcriptionModel,
  mcpServer,
  uploadedFile,
  usageEvent,
} from "@/lib/db/schema";
import { encryptString } from "@/lib/crypto/encryption";
import { materializeServerTools } from "@/lib/mcp/templates/materialize";
import type { ToolContext } from "@/lib/mcp/templates/types";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { TranscribeFn } from "@/lib/files/extract";
import { createMcpUploadedFile } from "@/lib/files/uploaded-files";
import {
  resolveDefaultTranscriptionModel,
  setTranscriptionModelDefault,
} from "@/lib/providers/transcription-models";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";
// Side-effect: register the bundled templates (incl. audio-transcription).
import "@/mcp-templates";

const PUBLIC_BASE_URL = "http://localhost:3000";
const SESSION_ID = "sess-audio-1";
const DIM = 1536;

// Stub the provider transcription call. Model resolution + usage recording
// downstream stay real (so the per-minute cost computation is covered).
const stubTranscribe: TranscribeFn = async () => ({
  text: "Hej och välkommen. Idag pratar vi om budgeten.",
  segments: [
    { text: "Hej och välkommen.", startSecond: 0, endSecond: 3 },
    { text: "Idag pratar vi om budgeten.", startSecond: 3, endSecond: 7 },
  ],
  language: "sv",
  durationInSeconds: 7,
});

/** A 1-second 8 kHz mono 8-bit PCM WAV, so music-metadata has real headers to probe. */
function minimalWav(): Buffer {
  const sampleRate = 8000;
  const channels = 1;
  const bytesPerSample = 1; // 8-bit
  const dataSize = sampleRate * channels * bytesPerSample; // 1 second
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * bytesPerSample, 28);
  buf.writeUInt16LE(channels * bytesPerSample, 32);
  buf.writeUInt16LE(bytesPerSample * 8, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataSize, 40);
  buf.fill(128, 44); // 8-bit PCM silence
  return buf;
}

let serverId: string;
let slug: string;
let credentialId: string;
let embeddingModelId: string;
let completionModelId: string;
let transcriptionModelId: string;
let toolCtx: ToolContext;

type TestHandler = (
  input: Record<string, unknown>,
  extra: { sessionId?: string },
) => Promise<{
  content: Array<{ type: string; text?: string }>;
  structuredContent?: unknown;
  isError?: boolean;
}>;

function captureHandler(tool: ToolDefinition): TestHandler {
  let captured: TestHandler | undefined;
  const fakeServer = {
    registerTool: (_n: string, _m: unknown, handler: TestHandler) => {
      captured = handler;
    },
    // transcribe also registers a ui:// resource; no-op it in the fake.
    registerResource: () => {},
  };
  // The real signature is `register(server: McpServer)`; our fake implements
  // only the two methods this tool touches.
  tool.register(fakeServer as unknown as Parameters<ToolDefinition["register"]>[0]);
  if (!captured) throw new Error("tool did not register a handler");
  return captured;
}

function tools() {
  return materializeServerTools(
    {
      id: serverId,
      templateId: "audio-transcription",
      parameterValues: {
        embedding_model_id: embeddingModelId,
        completion_model_id: completionModelId,
        transcription_model_id: transcriptionModelId,
      },
    },
    toolCtx,
  );
}

beforeAll(async () => {
  credentialId = randomUUID();
  await db.insert(providerCredential).values({
    id: credentialId,
    kind: "openai-compatible",
    label: "test-berget",
    baseUrl: "https://api.berget.ai/v1",
    apiKeyEncrypted: encryptString("sk-test"),
    apiKeyPreview: "test",
  });
  embeddingModelId = randomUUID();
  await db.insert(embeddingModel).values({
    id: embeddingModelId,
    name: "test-embed",
    providerCredentialId: credentialId,
    modelName: "text-embedding-3-small",
    dim: DIM,
    seq: 991001,
  });
  completionModelId = randomUUID();
  await db.insert(completionModel).values({
    id: completionModelId,
    name: "test-chat",
    providerCredentialId: credentialId,
    modelName: "gpt-4o-mini",
  });
  transcriptionModelId = randomUUID();
  await db.insert(transcriptionModel).values({
    id: transcriptionModelId,
    name: "KB-Whisper",
    providerCredentialId: credentialId,
    modelName: "KBLab/kb-whisper-large",
    pricingCurrency: "EUR",
    pricePerMinute: "0.003",
    isDefault: true,
  });
  serverId = randomUUID();
  slug = `audio-${serverId.slice(0, 8)}`;
  await db.insert(mcpServer).values({
    id: serverId,
    slug,
    name: "audio-test",
    templateId: "audio-transcription",
    parameterValues: {
      embedding_model_id: embeddingModelId,
      completion_model_id: completionModelId,
      transcription_model_id: transcriptionModelId,
    },
  });
  toolCtx = {
    mcpServerId: serverId,
    mcpServerSlug: slug,
    publicBaseUrl: PUBLIC_BASE_URL,
    caller: null,
    locale: "sv",
  };
});

afterAll(async () => {
  await db.delete(usageEvent).where(eq(usageEvent.modelId, transcriptionModelId));
  await db.delete(uploadedFile).where(eq(uploadedFile.mcpServerId, serverId));
  await db.delete(mcpServer).where(eq(mcpServer.id, serverId));
  await db.delete(transcriptionModel).where(eq(transcriptionModel.id, transcriptionModelId));
  await db.delete(embeddingModel).where(eq(embeddingModel.id, embeddingModelId));
  await db.delete(completionModel).where(eq(completionModel.id, completionModelId));
  await db.delete(providerCredential).where(eq(providerCredential.id, credentialId));
});

async function ingestAudio(): Promise<string> {
  const fileId = randomUUID();
  await createMcpUploadedFile({
    id: fileId,
    mcpServerId: serverId,
    mcpSessionId: SESSION_ID,
    name: "council-meeting.mp3",
    mimeType: "audio/mpeg",
    sizeBytes: 1024,
    embeddingModelId,
    transcriptionModelId,
    storageKey: `mcp/${serverId}/${SESSION_ID}/${fileId}/council-meeting.mp3`,
    contentHash: Buffer.from("hash"),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });
  await processFileIngest(fileId, {
    rawBytesOverride: Buffer.from("fake-mp3-bytes"),
    embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    transcribeOverride: stubTranscribe,
  });
  return fileId;
}

describe("audio-transcription template", () => {
  it("transcribes on ingest and persists time-coded segments", async () => {
    const fileId = await ingestAudio();
    const [row] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, fileId)).limit(1);
    expect(row?.status).toBe("ready");
    expect(row?.transcriptLanguage).toBe("sv");
    expect(row?.durationSeconds).toBe(7);
    expect(row?.transcriptSegments).toHaveLength(2);
    expect(row?.transcriptSegments?.[0]).toMatchObject({ start: 0, end: 3 });
    // Transcript text reached extracted_markdown with inline [mm:ss] markers.
    expect(row?.extractedMarkdown).toContain("[0:00]");
    expect(row?.extractedMarkdown).toContain("budgeten");
  });

  it("records a per-minute transcription usage_event", async () => {
    const [evt] = await db
      .select()
      .from(usageEvent)
      .where(and(eq(usageEvent.modelId, transcriptionModelId), eq(usageEvent.kind, "transcribe")))
      .limit(1);
    expect(evt).toBeTruthy();
    expect(evt?.modelKind).toBe("transcription");
    expect(evt?.audioSeconds).toBe(7);
    // 7s ÷ 60 × 0.003 EUR/min = 0.00035 EUR.
    expect(evt?.costCurrency).toBe("EUR");
    expect(Number(evt?.costTotal)).toBeCloseTo(0.00035, 8);
  });

  it("the transcribe tool returns transcript text + structured timings", async () => {
    const fileId = await ingestAudio();
    const tool = (await tools()).find((t) => t.name === "transcribe");
    expect(tool).toBeTruthy();
    const handler = captureHandler(tool!);

    // Explicit file_id.
    const byId = await handler(
      { file_id: `council-meeting.mp3#${fileId}` },
      { sessionId: SESSION_ID },
    );
    expect(byId.isError).toBeFalsy();
    expect(byId.content[0]?.text).toContain("[0:00] Hej och välkommen.");
    expect(byId.content[0]?.text).toContain("[0:03] Idag pratar vi om budgeten.");
    const sc = byId.structuredContent as {
      file_id: string;
      language: string;
      duration_seconds: number;
      segments: Array<{ start: number; end: number; text: string }>;
    };
    expect(sc.language).toBe("sv");
    expect(sc.duration_seconds).toBe(7);
    expect(sc.segments).toHaveLength(2);
    // structuredContent.file_id is the canonical composite, echoable through
    // FileRefSchema by follow-up qa/summarize/delete calls.
    expect(sc.file_id).toBe(`council-meeting.mp3#${fileId}`);

    // Default to latest audio file when file_id omitted.
    const latest = await handler({}, { sessionId: SESSION_ID });
    expect(latest.isError).toBeFalsy();
    expect(latest.content[0]?.text).toContain("budgeten");
    // Even the latest-file path returns the composite, not a bare UUID.
    expect((latest.structuredContent as { file_id: string }).file_id).toBe(
      `council-meeting.mp3#${fileId}`,
    );
  });

  it("the transcribe tool rejects a non-audio file id", async () => {
    // A text/PDF file id must not resolve through the audio-only lookup —
    // otherwise transcribe would answer with an empty transcript for a file
    // that was never transcribed.
    const docId = randomUUID();
    await createMcpUploadedFile({
      id: docId,
      mcpServerId: serverId,
      mcpSessionId: SESSION_ID,
      name: "report.pdf",
      mimeType: "application/pdf",
      sizeBytes: 512,
      embeddingModelId,
      storageKey: `mcp/${serverId}/${SESSION_ID}/${docId}/report.pdf`,
      contentHash: Buffer.from("pdfhash"),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    const handler = captureHandler((await tools()).find((t) => t.name === "transcribe")!);
    const res = await handler({ file_id: `report.pdf#${docId}` }, { sessionId: SESSION_ID });
    expect(res.isError).toBe(true);
    expect(res.content[0]?.text).toContain("audio file not found");
  });

  it("the audio_metadata tool returns probed technical metadata", async () => {
    const wav = minimalWav();
    const fileId = randomUUID();
    await createMcpUploadedFile({
      id: fileId,
      mcpServerId: serverId,
      mcpSessionId: SESSION_ID,
      name: "tone.wav",
      mimeType: "audio/wav",
      sizeBytes: wav.length,
      embeddingModelId,
      transcriptionModelId,
      storageKey: `mcp/${serverId}/${SESSION_ID}/${fileId}/tone.wav`,
      contentHash: Buffer.from("wavhash"),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    await processFileIngest(fileId, {
      rawBytesOverride: wav,
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
      transcribeOverride: stubTranscribe,
    });

    const tool = (await tools()).find((t) => t.name === "audio_metadata");
    expect(tool).toBeTruthy();
    const handler = captureHandler(tool!);
    const res = await handler({ file_id: `tone.wav#${fileId}` }, { sessionId: SESSION_ID });
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent as {
      file_id: string;
      mime_type: string;
      size_bytes: number;
      duration_seconds: number | null;
      audio: {
        container: string | null;
        sampleRate: number | null;
        numberOfChannels: number | null;
        durationSeconds: number | null;
      } | null;
    };
    expect(sc.file_id).toBe(`tone.wav#${fileId}`);
    expect(sc.mime_type).toBe("audio/wav");
    expect(sc.size_bytes).toBe(wav.length);
    // Probed from the WAV header at ingest — authoritative over the stub's 7s.
    expect(sc.audio?.container).toBe("WAVE");
    expect(sc.audio?.sampleRate).toBe(8000);
    expect(sc.audio?.numberOfChannels).toBe(1);
    expect(sc.audio?.durationSeconds).toBeCloseTo(1, 1);
    expect(sc.duration_seconds).toBe(1);
  });

  it("is self-contained: exposes the URL-ingest tool as ingest_audiofiles", async () => {
    const names = (await tools()).map((t) => t.name);
    expect(names).toContain("ingest_audiofiles");
    expect(names).not.toContain("ingest_urls");
    // The whole audio surface materializes from this template alone — no
    // file-workbench server required.
    expect(names).toEqual(
      expect.arrayContaining([
        "ingest_audiofiles",
        "list_files",
        "transcribe",
        "audio_metadata",
        "qa",
        "summarize",
      ]),
    );
  });

  it("setTranscriptionModelDefault leaves the existing default intact for an unknown id", async () => {
    // A stale UI action / bad id must NOT clear every default and set none —
    // that would break audio ingest with "no transcription model configured".
    const res = await setTranscriptionModelDefault(randomUUID());
    expect(res).toBeNull();
    const stillDefault = await resolveDefaultTranscriptionModel();
    expect(stillDefault?.transcriptionModelId).toBe(transcriptionModelId);
  });

  it("the transcribe tool errors when no audio file exists in the session", async () => {
    const handler = captureHandler((await tools()).find((t) => t.name === "transcribe")!);
    const res = await handler({}, { sessionId: "empty-session-xyz" });
    expect(res.isError).toBe(true);
    expect(res.content[0]?.text).toContain("no audio file found");
  });
});
