/**
 * Task read-model (D0 — the durable-handle layer the MCP tasks extension
 * will serve): identity + TTL live on the `task` row, status is computed on
 * read by the kind adapter from the authoritative domain state.
 *
 *   - createTask upserts on (kind, subject_ref) — same handle, fresh TTL;
 *   - the transcription adapter maps the uploaded_file lifecycle to task
 *     states (working → completed / failed), including a vanished subject;
 *   - expired handles resolve to null (task not found);
 *   - cleanup reaps expired rows.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { task, uploadedFile } from "@/lib/db/schema";
import { createMcpUploadedFile } from "@/lib/files/uploaded-files";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import {
  cleanupExpiredTasks,
  createTask,
  loadTask,
  taskStatusById,
  uuidv7,
} from "@/lib/tasks/store";
import { AUDIO_TRANSCRIPTION_TASK_KIND } from "@/lib/tasks/transcription";
import { mintTestWorkspace } from "../helpers/workspace";
import { closeQueueConnections } from "@/lib/queue/queues";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE task, uploaded_file, workspace, embedding_model, provider_credential RESTART IDENTITY CASCADE`,
  );
});

async function seedAudioFile(status: "queued" | "processing" | "ready" | "failed") {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `task-${randomUUID().slice(0, 8)}`,
    apiKey: "sk-test-XXXX",
  });
  const model = await createEmbeddingModel({
    name: `task-embed-${randomUUID().slice(0, 8)}`,
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const serverId = randomUUID();
  const workspaceId = await mintTestWorkspace({ mcpServerId: serverId });
  const fileId = randomUUID();
  await createMcpUploadedFile({
    id: fileId,
    mcpServerId: serverId,
    workspaceId,
    name: "meeting.mp3",
    mimeType: "audio/mpeg",
    sizeBytes: 1024,
    embeddingModelId: model.id,
    storageKey: `mcp/${serverId}/${workspaceId}/${fileId}/meeting.mp3`,
    contentHash: Buffer.from(`hash-${fileId}`),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });
  await db.update(uploadedFile).set({ status }).where(eq(uploadedFile.id, fileId));
  return { fileId, serverId, workspaceId };
}

describe("task store", () => {
  it("mints time-sortable task_<uuidv7> handles", async () => {
    const a = uuidv7();
    await new Promise((r) => setTimeout(r, 5));
    const b = uuidv7();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a < b).toBe(true);
  });

  it("upserts on (kind, subject_ref): same handle, refreshed TTL", async () => {
    const { fileId } = await seedAudioFile("processing");
    const first = await createTask({ kind: AUDIO_TRANSCRIPTION_TASK_KIND, subjectRef: fileId });
    const again = await createTask({ kind: AUDIO_TRANSCRIPTION_TASK_KIND, subjectRef: fileId });
    expect(again.id).toBe(first.id);
    expect(again.ttlExpiresAt.getTime()).toBeGreaterThanOrEqual(first.ttlExpiresAt.getTime());
    const rows = await db.select().from(task);
    expect(rows).toHaveLength(1);
  });

  it("computes transcription status from the authoritative file row", async () => {
    const { fileId } = await seedAudioFile("processing");
    const t = await createTask({ kind: AUDIO_TRANSCRIPTION_TASK_KIND, subjectRef: fileId });

    // processing → working
    let s = await taskStatusById(t.id);
    expect(s?.status).toMatchObject({ state: "working", detail: "transcribing" });

    // ready + transcript → completed
    await db
      .update(uploadedFile)
      .set({
        status: "ready",
        transcriptSegments: [{ start: 0, end: 1, text: "hej" }],
      })
      .where(eq(uploadedFile.id, fileId));
    s = await taskStatusById(t.id);
    expect(s?.status.state).toBe("completed");

    // failed → failed with the row's error
    await db
      .update(uploadedFile)
      .set({ status: "failed", error: "provider exploded", transcriptSegments: null })
      .where(eq(uploadedFile.id, fileId));
    s = await taskStatusById(t.id);
    expect(s?.status).toMatchObject({ state: "failed", error: "provider exploded" });
  });

  it("reports failed when the subject row vanished", async () => {
    const { fileId } = await seedAudioFile("ready");
    const t = await createTask({ kind: AUDIO_TRANSCRIPTION_TASK_KIND, subjectRef: fileId });
    await db.delete(uploadedFile).where(eq(uploadedFile.id, fileId));
    const s = await taskStatusById(t.id);
    expect(s?.status.state).toBe("failed");
    expect(s?.status.error).toContain("no longer exists");
  });

  it("treats expired handles as not found, and cleanup reaps them", async () => {
    const { fileId } = await seedAudioFile("processing");
    const t = await createTask({ kind: AUDIO_TRANSCRIPTION_TASK_KIND, subjectRef: fileId });
    await db
      .update(task)
      .set({ ttlExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(task.id, t.id));

    expect(await loadTask(t.id)).toBeNull();
    expect(await taskStatusById(t.id)).toBeNull();

    const reaped = await cleanupExpiredTasks();
    expect(reaped).toBe(1);
    const rows = await db.select().from(task);
    expect(rows).toHaveLength(0);
  });
});
