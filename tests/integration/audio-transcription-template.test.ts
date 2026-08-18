/**
 * audio-transcription template — integration coverage for the lazy
 * (consent-first) flow: ingest stores bytes + probes container metadata only;
 * the `transcribe` MCP tool STARTS the billed transcription (with a
 * deterministic cost quote) via the transcribe-audio job; once the job runs,
 * `transcribe` returns text + structured timings and a per-minute
 * `usage_event` is recorded. `qa`/`summarize` reject untranscribed audio with
 * a pointer to transcribe.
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
  uploadedFile,
  usageEvent,
  workspace,
} from "@/lib/db/schema";
import { encryptString } from "@/lib/crypto/encryption";
import { buildToolDefinitions } from "@/lib/mcp/templates/materialize";
import { fileToolDefs } from "@/mcp-templates/shared/file-tools";
import type { ToolContext } from "@/lib/mcp/templates/types";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { TranscribeFn } from "@/lib/files/extract";
import {
  claimAudioTranscription,
  createMcpUploadedFile,
  waitForTranscript,
} from "@/lib/files/uploaded-files";
import { buildAudioGetTranscriptTool } from "@/lib/mcp/tools/audio/get-transcript";
import {
  resolveDefaultTranscriptionModel,
  setTranscriptionModelDefault,
} from "@/lib/providers/transcription-models";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { processAudioTranscription } from "@/lib/files/process-audio-transcription";
import { closeFileIngestQueueConnections } from "@/lib/queue/file-ingest-queue";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { mintTestWorkspace } from "../helpers/workspace";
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

function captureRegistration(tool: ToolDefinition): {
  handler: TestHandler;
  config: { outputSchema?: Record<string, unknown> };
} {
  let captured: TestHandler | undefined;
  let config: { outputSchema?: Record<string, unknown> } | undefined;
  const fakeServer = {
    registerTool: (
      _n: string,
      cfg: { outputSchema?: Record<string, unknown> },
      handler: TestHandler,
    ) => {
      captured = handler;
      config = cfg;
    },
    // transcribe also registers a ui:// resource; no-op it in the fake.
    registerResource: () => {},
  };
  // The real signature is `register(server: McpServer)`; our fake implements
  // only the two methods this tool touches.
  tool.register(fakeServer as unknown as Parameters<ToolDefinition["register"]>[0]);
  if (!captured || !config) throw new Error("tool did not register a handler");
  return { handler: captured, config };
}

function captureHandler(tool: ToolDefinition): TestHandler {
  return captureRegistration(tool).handler;
}

function tools() {
  // The runtime surface's audio/file cluster, built from the same shared defs
  // `runtimeToolDefs` emits (audio consumers gated on a transcription model).
  return buildToolDefinitions(
    fileToolDefs({
      consumers: [
        "ingest",
        "list",
        "delete",
        "qa",
        "summarize",
        "transcribe",
        "getTranscript",
        "transcriptionStatus",
        "audioMetadata",
      ],
      embeddingModelId,
      completionModelId,
      transcriptionModelId,
      pinnedCollectionIds: [],
    }),
    toolCtx,
    {},
    { scopeSuffix: "", overrideFor: () => undefined },
  );
}

beforeAll(async () => {
  credentialId = randomUUID();
  await db.insert(providerCredential).values({
    id: credentialId,
    kind: "openai-compatible",
    label: "test-cred",
    baseUrl: "https://llm.example/v1",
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
  // The surface id is a soft ref (a runtime channel's id in production) —
  // no row backs it.
  serverId = randomUUID();
  slug = `audio-${serverId.slice(0, 8)}`;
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
  await db.delete(workspace).where(eq(workspace.mcpServerId, serverId));
  await db.delete(transcriptionModel).where(eq(transcriptionModel.id, transcriptionModelId));
  await db.delete(embeddingModel).where(eq(embeddingModel.id, embeddingModelId));
  await db.delete(completionModel).where(eq(completionModel.id, completionModelId));
  await db.delete(providerCredential).where(eq(providerCredential.id, credentialId));
  // The transcribe tool's start path enqueues a real BullMQ job in tests.
  await closeFileIngestQueueConnections();
});

/**
 * One workspace per transport session id, memoized — files ingested under the
 * same session must share a workspace so "latest audio in this workspace"
 * behaves like the old per-session lookup.
 */
const workspaceBySession = new Map<string, string>();
async function workspaceForSession(sessionId: string): Promise<string> {
  let wsId = workspaceBySession.get(sessionId);
  if (!wsId) {
    wsId = await mintTestWorkspace({ mcpServerId: serverId, originMcpSessionId: sessionId });
    workspaceBySession.set(sessionId, wsId);
  }
  return wsId;
}

/** Ingest (store + probe only — no transcription happens here anymore). */
async function ingestAudio(opts: { sessionId?: string; bytes?: Buffer; name?: string } = {}) {
  const fileId = randomUUID();
  const sessionId = opts.sessionId ?? SESSION_ID;
  const workspaceId = await workspaceForSession(sessionId);
  const name = opts.name ?? "council-meeting.mp3";
  await createMcpUploadedFile({
    id: fileId,
    mcpServerId: serverId,
    workspaceId,
    name,
    mimeType: name.endsWith(".wav") ? "audio/wav" : "audio/mpeg",
    sizeBytes: opts.bytes?.length ?? 1024,
    embeddingModelId,
    transcriptionModelId,
    storageKey: `mcp/${serverId}/${workspaceId}/${fileId}/${name}`,
    contentHash: Buffer.from(`hash-${fileId}`),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });
  await processFileIngest(fileId, {
    rawBytesOverride: opts.bytes ?? Buffer.from("fake-mp3-bytes"),
    embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
  });
  return fileId;
}

/** Run the transcribe-audio job inline (what the worker does after the tool's start). */
async function runTranscriptionJob(fileId: string, bytes?: Buffer) {
  await processAudioTranscription(fileId, {
    rawBytesOverride: bytes ?? Buffer.from("fake-mp3-bytes"),
    embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    transcribeOverride: stubTranscribe,
  });
}

describe("audio-transcription template", () => {
  it("ingest stores + probes only — no transcription, no billing", async () => {
    const wav = minimalWav();
    const fileId = await ingestAudio({ bytes: wav, name: "tone.wav", sessionId: "sess-probe" });
    const [row] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, fileId)).limit(1);
    expect(row?.status).toBe("ready");
    // Untranscribed: segments null, no transcript text, no language.
    expect(row?.transcriptSegments).toBeNull();
    expect(row?.transcriptLanguage).toBeNull();
    expect(row?.extractedMarkdown).toBe("");
    // Probed from the WAV header, locally and for free.
    expect(row?.audioMetadata?.container).toBe("WAVE");
    expect(row?.durationSeconds).toBe(1);
  });

  it("full flow: transcribe starts the job, get_transcript returns the transcript", async () => {
    const fileId = await ingestAudio();
    const all = await tools();
    const transcribe = captureHandler(all.find((t) => t.name === "transcribe")!);
    const getTranscript = captureHandler(all.find((t) => t.name === "get_transcript")!);
    const ref = `council-meeting.mp3#${fileId}`;

    // 1st call: starts the billed job. Fake bytes defeat the probe, so the
    // quote degrades to the explicit unknown_duration basis.
    const started = await transcribe({ file_id: ref }, { sessionId: SESSION_ID });
    expect(started.isError).toBeFalsy();
    expect(started.content[0]?.text).toContain("transcription started");
    expect(started.content[0]?.text).toContain("get_transcript");
    expect(started.content[0]?.text).toContain("NEVER promise to report back");
    const sc1 = started.structuredContent as {
      status: string;
      estimated_cost: { amount: number | null; basis: string };
    };
    expect(sc1.status).toBe("started");
    expect(sc1).not.toHaveProperty("segments");
    expect(sc1.estimated_cost.basis).toBe("unknown_duration");
    expect(sc1.estimated_cost.amount).toBeNull();

    // The claim flipped the row to processing → transcribe again is an error
    // pointer (it never silently re-bills), and get_transcript without wait is
    // a non-error "transcribing" result.
    const polling = await transcribe({ file_id: ref }, { sessionId: SESSION_ID });
    expect(polling.isError).toBe(true);
    expect(polling.content[0]?.text).toContain("did NOT start a new one");
    const stillRunning = await getTranscript({ file_id: ref }, { sessionId: SESSION_ID });
    expect(stillRunning.isError).toBeFalsy();
    expect((stillRunning.structuredContent as { status: string }).status).toBe("transcribing");
    expect(stillRunning.content[0]?.text).toContain("still being transcribed");

    // The worker runs the job.
    await runTranscriptionJob(fileId);

    // get_transcript: the transcript.
    const done = await getTranscript({ file_id: ref }, { sessionId: SESSION_ID });
    expect(done.isError).toBeFalsy();
    expect(done.content[0]?.text).toContain("[0:00] Hej och välkommen.");
    expect(done.content[0]?.text).toContain("[0:03] Idag pratar vi om budgeten.");
    const sc2 = done.structuredContent as {
      file_id: string;
      status: string;
      language: string;
      duration_seconds: number;
      estimated_cost: { amount: number | null; basis: string };
      segments: Array<{ start: number; end: number; text: string }>;
    };
    expect(sc2.status).toBe("ready");
    expect(sc2.language).toBe("sv");
    expect(sc2.duration_seconds).toBe(7);
    expect(sc2.segments).toHaveLength(2);
    expect(sc2.estimated_cost.basis).toBe("already_transcribed");
    expect(sc2.estimated_cost.amount).toBe(0);
    // structuredContent.file_id is the canonical composite, echoable through
    // FileRefSchema by follow-up qa/summarize/delete calls.
    expect(sc2.file_id).toBe(ref);

    // Default-to-latest path also returns the composite, not a bare UUID.
    const latest = await getTranscript({}, { sessionId: SESSION_ID });
    expect((latest.structuredContent as { file_id: string }).file_id).toBe(ref);

    // transcribe on the transcribed file: a short non-error notice, no
    // transcript body, nothing re-billed.
    const already = await transcribe({ file_id: ref }, { sessionId: SESSION_ID });
    expect(already.isError).toBeFalsy();
    expect(already.content[0]?.text).toContain("already transcribed");
    expect(already.content[0]?.text).toContain("get_transcript");
    const scAlready = already.structuredContent as {
      status: string;
      estimated_cost: { amount: number | null; basis: string };
    };
    expect(scAlready.status).toBe("already_transcribed");
    expect(scAlready).not.toHaveProperty("segments");
    expect(scAlready.estimated_cost.basis).toBe("already_transcribed");

    // The job (not ingest) recorded the per-minute usage event.
    const [evt] = await db
      .select()
      .from(usageEvent)
      .where(and(eq(usageEvent.modelId, transcriptionModelId), eq(usageEvent.kind, "transcribe")))
      .limit(1);
    expect(evt?.modelKind).toBe("transcription");
    expect(evt?.audioSeconds).toBe(7);
    // 7s ÷ 60 × 0.003 EUR/min = 0.00035 EUR.
    expect(evt?.costCurrency).toBe("EUR");
    expect(Number(evt?.costTotal)).toBeCloseTo(0.00035, 8);
  });

  it("quotes a deterministic price when the duration is known", async () => {
    const wav = minimalWav();
    const fileId = await ingestAudio({ bytes: wav, name: "quoted.wav", sessionId: "sess-quote" });
    const handler = captureHandler((await tools()).find((t) => t.name === "transcribe")!);
    const res = await handler({ file_id: `quoted.wav#${fileId}` }, { sessionId: "sess-quote" });
    const sc = res.structuredContent as {
      status: string;
      estimated_cost: { amount: number | null; currency: string | null; basis: string };
    };
    expect(sc.status).toBe("started");
    expect(sc.estimated_cost.basis).toBe("quote");
    // 1s ÷ 60 × 0.003 EUR/min
    expect(sc.estimated_cost.amount).toBeCloseTo(0.00005, 8);
    expect(sc.estimated_cost.currency).toBe("EUR");
    expect(res.content[0]?.text).toContain("EUR");
  });

  it("audio_metadata is a free dry-run: probed metadata + transcription quote", async () => {
    const wav = minimalWav();
    const fileId = await ingestAudio({ bytes: wav, name: "meta.wav", sessionId: "sess-meta" });
    const handler = captureHandler((await tools()).find((t) => t.name === "audio_metadata")!);
    const res = await handler({ file_id: `meta.wav#${fileId}` }, { sessionId: "sess-meta" });
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent as {
      mime_type: string;
      duration_seconds: number | null;
      transcribed: boolean;
      segment_count: number;
      estimated_transcription_cost: { amount: number | null; basis: string };
      audio: { container: string | null; sampleRate: number | null } | null;
    };
    expect(sc.mime_type).toBe("audio/wav");
    expect(sc.audio?.container).toBe("WAVE");
    expect(sc.audio?.sampleRate).toBe(8000);
    expect(sc.duration_seconds).toBe(1);
    expect(sc.transcribed).toBe(false);
    expect(sc.segment_count).toBe(0);
    expect(sc.estimated_transcription_cost.basis).toBe("quote");
    expect(sc.estimated_transcription_cost.amount).toBeCloseTo(0.00005, 8);
  });

  it("qa and summarize reject untranscribed audio with a transcribe pointer", async () => {
    const fileId = await ingestAudio({ sessionId: "sess-guard", name: "raw.mp3" });
    const all = await tools();
    const summarize = captureHandler(all.find((t) => t.name === "summarize")!);
    const res = await summarize({ file_id: `raw.mp3#${fileId}` }, { sessionId: "sess-guard" });
    expect(res.isError).toBe(true);
    expect(res.content[0]?.text).toContain("not transcribed yet");
    expect(res.content[0]?.text).toContain("transcribe");

    const qa = captureHandler(all.find((t) => t.name === "qa")!);
    const qaRes = await qa(
      { question: "Vad handlar mötet om?", file_ids: [`raw.mp3#${fileId}`] },
      { sessionId: "sess-guard" },
    );
    expect(qaRes.isError).toBe(true);
    expect(qaRes.content[0]?.text).toContain("not transcribed yet");
  });

  it("renders SRT and VTT via get_transcript's format param once transcribed", async () => {
    const fileId = await ingestAudio({ sessionId: "sess-fmt", name: "fmt.mp3" });
    await runTranscriptionJob(fileId);
    const handler = captureHandler((await tools()).find((t) => t.name === "get_transcript")!);
    const ref = `fmt.mp3#${fileId}`;

    const srt = await handler({ file_id: ref, format: "srt" }, { sessionId: "sess-fmt" });
    expect(srt.isError).toBeFalsy();
    expect(srt.content[0]?.text).toContain("1\n00:00:00,000 --> 00:00:03,000\nHej och välkommen.");
    expect(srt.content[0]?.text).toContain("2\n00:00:03,000 --> 00:00:07,000");

    const vtt = await handler({ file_id: ref, format: "vtt" }, { sessionId: "sess-fmt" });
    expect(vtt.isError).toBeFalsy();
    expect(vtt.content[0]?.text?.startsWith("WEBVTT\n\n")).toBe(true);
    expect(vtt.content[0]?.text).toContain("00:00:00.000 --> 00:00:03.000");

    // structuredContent stays canonical regardless of the text format.
    for (const res of [srt, vtt]) {
      const sc = res.structuredContent as { file_id: string; segments: unknown[] };
      expect(sc.file_id).toBe(ref);
      expect(sc.segments).toHaveLength(2);
    }
  });

  it("the transcribe tool rejects a non-audio file id", async () => {
    // A text/PDF file id must not resolve through the audio-only lookup —
    // otherwise transcribe would try to start a billed job for a file that
    // was never audio in the first place.
    const docId = randomUUID();
    const workspaceId = await workspaceForSession(SESSION_ID);
    await createMcpUploadedFile({
      id: docId,
      mcpServerId: serverId,
      workspaceId,
      name: "report.pdf",
      mimeType: "application/pdf",
      sizeBytes: 512,
      embeddingModelId,
      storageKey: `mcp/${serverId}/${workspaceId}/${docId}/report.pdf`,
      contentHash: Buffer.from("pdfhash"),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    const handler = captureHandler((await tools()).find((t) => t.name === "transcribe")!);
    const res = await handler({ file_id: `report.pdf#${docId}` }, { sessionId: SESSION_ID });
    expect(res.isError).toBe(true);
    expect(res.content[0]?.text).toContain("audio file not found");
  });

  it("the audio tools declare outputSchema on both surfaces", async () => {
    const all = await tools();
    for (const [name, keys] of [
      ["transcribe", ["file_id", "name", "status", "duration_seconds", "estimated_cost"]],
      [
        "get_transcript",
        ["file_id", "name", "status", "language", "duration_seconds", "estimated_cost", "segments"],
      ],
      [
        "audio_metadata",
        [
          "file_id",
          "mime_type",
          "transcribed",
          "segment_count",
          "estimated_transcription_cost",
          "audio",
        ],
      ],
    ] as const) {
      const tool = all.find((t) => t.name === name)!;
      // ToolDefinition.outputSchema feeds the code-mode search_docs signatures…
      expect(tool.outputSchema).toBeDefined();
      // …and the registerTool config feeds tools/list + SDK result validation.
      const { config } = captureRegistration(tool);
      expect(config.outputSchema).toBeDefined();
      for (const key of keys) expect(config.outputSchema).toHaveProperty(key);
    }
  });

  it("both tools return an error result while the file is still processing", async () => {
    // Required by the SDK contract: with outputSchema declared, a non-error
    // result without conforming structuredContent is rejected — so the
    // poll-again path must be isError.
    const sessionId = "sess-audio-processing";
    const fileId = randomUUID();
    const workspaceId = await workspaceForSession(sessionId);
    await createMcpUploadedFile({
      id: fileId,
      mcpServerId: serverId,
      workspaceId,
      name: "pending.mp3",
      mimeType: "audio/mpeg",
      sizeBytes: 1024,
      embeddingModelId,
      transcriptionModelId,
      storageKey: `mcp/${serverId}/${workspaceId}/${fileId}/pending.mp3`,
      contentHash: Buffer.from("pendinghash"),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });

    const all = await tools();
    for (const name of ["transcribe", "audio_metadata"] as const) {
      const handler = captureHandler(all.find((t) => t.name === name)!);
      const res = await handler({ file_id: `pending.mp3#${fileId}` }, { sessionId });
      expect(res.isError).toBe(true);
      expect(res.content[0]?.text).toMatch(/transcription_status|list_files/);
    }

    // get_transcript's transcribing arm IS part of its output schema, so it
    // stays a non-error result the model can read calmly.
    const getTranscript = captureHandler(all.find((t) => t.name === "get_transcript")!);
    const res = await getTranscript({ file_id: `pending.mp3#${fileId}` }, { sessionId });
    expect(res.isError).toBeFalsy();
    expect((res.structuredContent as { status: string }).status).toBe("transcribing");
  });

  it("is self-contained: the runtime file cluster carries the audio tools", async () => {
    const names = (await tools()).map((t) => t.name);
    // The audio template's `ingest_audiofiles` rename died with the template —
    // the runtime surface serves one intake tool, `ingest_urls`.
    expect(names).toContain("ingest_urls");
    expect(names).toEqual(
      expect.arrayContaining([
        "ingest_urls",
        "list_files",
        "transcribe",
        "get_transcript",
        "transcription_status",
        "audio_metadata",
        "qa",
        "summarize",
      ]),
    );
  });

  it("transcription_status reports the lifecycle without starting anything", async () => {
    const fileId = await ingestAudio({ sessionId: "sess-status", name: "status.mp3" });
    const all = await tools();
    const status = captureHandler(all.find((t) => t.name === "transcription_status")!);
    const ref = `status.mp3#${fileId}`;

    const before = await status({ file_id: ref }, { sessionId: "sess-status" });
    expect(before.isError).toBeFalsy();
    const sc = before.structuredContent as { status: string; estimated_cost: { basis: string } };
    expect(sc.status).toBe("not_started");
    // A pure read — the row stays untranscribed ready.
    const [row] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, fileId)).limit(1);
    expect(row?.status).toBe("ready");
    expect(row?.transcriptSegments).toBeNull();

    const transcribe = captureHandler(all.find((t) => t.name === "transcribe")!);
    await transcribe({ file_id: ref }, { sessionId: "sess-status" });
    const during = await status({ file_id: ref }, { sessionId: "sess-status" });
    expect((during.structuredContent as { status: string }).status).toBe("transcribing");

    await runTranscriptionJob(fileId);
    const after = await status({ file_id: ref }, { sessionId: "sess-status" });
    const scAfter = after.structuredContent as {
      status: string;
      estimated_cost: { basis: string };
    };
    expect(scAfter.status).toBe("ready");
    expect(scAfter.estimated_cost.basis).toBe("already_transcribed");
    // The ready pointer sends the model to get_transcript, never back to
    // transcribe — a fetch must not render as a second "Transcribe audio" step.
    expect(after.content[0]?.text).toContain("get_transcript");
    expect(after.content[0]?.text).not.toContain("call transcribe");
  });

  it("a failed transcription surfaces via status, and transcribe retries explicitly", async () => {
    const fileId = await ingestAudio({ sessionId: "sess-fail", name: "fail.mp3" });
    // Simulate a failed transcribe-audio job (one attempt, no silent retry).
    await db
      .update(uploadedFile)
      .set({ status: "failed", error: "Invalid JSON response" })
      .where(eq(uploadedFile.id, fileId));

    const all = await tools();
    const status = captureHandler(all.find((t) => t.name === "transcription_status")!);
    const ref = `fail.mp3#${fileId}`;
    const failed = await status({ file_id: ref }, { sessionId: "sess-fail" });
    const sc = failed.structuredContent as { status: string; error: string | null };
    expect(sc.status).toBe("failed");
    expect(sc.error).toContain("Invalid JSON");

    // get_transcript on a failed file never restarts — it points at the
    // explicit, billed retry.
    const getTranscript = captureHandler(all.find((t) => t.name === "get_transcript")!);
    const failedFetch = await getTranscript({ file_id: ref }, { sessionId: "sess-fail" });
    expect(failedFetch.isError).toBe(true);
    expect(failedFetch.content[0]?.text).toContain("call transcribe to retry");

    // Calling transcribe again on a failed file is the explicit, billed retry.
    const transcribe = captureHandler(all.find((t) => t.name === "transcribe")!);
    const retry = await transcribe({ file_id: ref }, { sessionId: "sess-fail" });
    expect(retry.isError).toBeFalsy();
    expect(retry.content[0]?.text).toContain("retrying");
    expect((retry.structuredContent as { status: string }).status).toBe("started");

    await runTranscriptionJob(fileId);
    const done = await getTranscript({ file_id: ref }, { sessionId: "sess-fail" });
    expect(done.isError).toBeFalsy();
    expect(done.content[0]?.text).toContain("budgeten");
  });

  it("setTranscriptionModelDefault leaves the existing default intact for an unknown id", async () => {
    // A stale UI action / bad id must NOT clear every default and set none —
    // that would break audio transcription with "no transcription model configured".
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

  it("get_transcript never starts a transcription on an untranscribed file", async () => {
    const fileId = await ingestAudio({ sessionId: "sess-noauto", name: "noauto.mp3" });
    const handler = captureHandler((await tools()).find((t) => t.name === "get_transcript")!);
    const res = await handler({ file_id: `noauto.mp3#${fileId}` }, { sessionId: "sess-noauto" });
    expect(res.isError).toBe(true);
    expect(res.content[0]?.text).toContain("has not been transcribed");
    expect(res.content[0]?.text).toContain("never starts one");
    // The row was neither claimed nor enqueued — still untranscribed ready.
    const [row] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, fileId)).limit(1);
    expect(row?.status).toBe("ready");
    expect(row?.transcriptSegments).toBeNull();
  });

  describe("get_transcript wait", () => {
    /** Build get_transcript with a fast-poll (and optionally short-budget) wait. */
    function waitHandler(opts: { timeoutMs?: number } = {}) {
      return captureHandler(
        buildAudioGetTranscriptTool({
          toolName: "get_transcript",
          ctx: toolCtx,
          deps: {
            waitForTranscript: (id, o) => waitForTranscript(id, { ...o, ...opts, pollMs: 10 }),
          },
        }),
      );
    }

    it("returns the transcript when the job completes mid-wait", async () => {
      const fileId = await ingestAudio({ sessionId: "sess-wait-ok", name: "wait-ok.mp3" });
      expect(await claimAudioTranscription(fileId)).toBe(true);
      const finishJob = new Promise<void>((resolve) =>
        setTimeout(() => runTranscriptionJob(fileId).then(resolve), 50),
      );
      const res = await waitHandler()(
        { file_id: `wait-ok.mp3#${fileId}`, wait: true },
        { sessionId: "sess-wait-ok" },
      );
      await finishJob;
      expect(res.isError).toBeFalsy();
      expect(res.content[0]?.text).toContain("budgeten");
      const sc = res.structuredContent as { status: string; segments: unknown[] };
      expect(sc.status).toBe("ready");
      expect(sc.segments).toHaveLength(2);
    });

    it("returns a non-error still-transcribing result when the budget runs out", async () => {
      const fileId = await ingestAudio({ sessionId: "sess-wait-to", name: "wait-to.mp3" });
      expect(await claimAudioTranscription(fileId)).toBe(true);
      const res = await waitHandler({ timeoutMs: 50 })(
        { file_id: `wait-to.mp3#${fileId}`, wait: true },
        { sessionId: "sess-wait-to" },
      );
      expect(res.isError).toBeFalsy();
      expect((res.structuredContent as { status: string }).status).toBe("transcribing");
      expect(res.content[0]?.text).toContain("after waiting");
      expect(res.content[0]?.text).toContain("NEVER promise to report back");
    });

    it("surfaces a job that fails mid-wait", async () => {
      const fileId = await ingestAudio({ sessionId: "sess-wait-fail", name: "wait-fail.mp3" });
      expect(await claimAudioTranscription(fileId)).toBe(true);
      // Drizzle builders are lazy thenables — `.then` is what executes the
      // UPDATE, so keep the promise and await it after the wait resolves.
      const failJob = new Promise<void>((resolve) =>
        setTimeout(() => {
          void db
            .update(uploadedFile)
            .set({ status: "failed", error: "provider exploded" })
            .where(eq(uploadedFile.id, fileId))
            .then(() => resolve());
        }, 50),
      );
      const res = await waitHandler()(
        { file_id: `wait-fail.mp3#${fileId}`, wait: true },
        { sessionId: "sess-wait-fail" },
      );
      await failJob;
      expect(res.isError).toBe(true);
      expect(res.content[0]?.text).toContain("provider exploded");
      expect(res.content[0]?.text).toContain("call transcribe to retry");
    });
  });
});
