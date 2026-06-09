/**
 * Exec-worker isolation for tabular queries (Phase 3).
 *
 * The `query_table` SQL execution is dispatched to the `exec` BullMQ worker
 * instead of running in the web request process, via a request/reply round trip
 * (`dispatchExecQuery` → `Job.waitUntilFinished`). This is the codebase's only
 * synchronous queue pattern, so these tests cover it directly:
 *   1. A query dispatched to a running worker returns rows.
 *   2. A DuckDB rejection (bad SQL) surfaces its message across the boundary.
 *   3. With `EXEC_INLINE=false`, the `executeTabularQuery` seam routes through
 *      the worker (not inline).
 *   4. The request/reply ceiling rejects if no worker handles the job in time.
 */
import { Queue, QueueEvents, type Worker } from "bullmq";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { uploadedFile } from "@/lib/db/schema";
import { _resetConfigCache } from "@/lib/config";
import { redisConnection } from "@/lib/queue/connection";
import { runJobAndWait } from "@/lib/queue/request-reply";
import {
  closeExecQueueConnections,
  dispatchExecQuery,
  type ExecQueryJobData,
} from "@/lib/queue/exec-queue";
import { startExecWorker } from "@/workers/start/exec";
import { executeTabularQuery } from "@/lib/files/tabular/execute-query";
import { tabularQueryLimits } from "@/lib/sandbox/limits";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCompletionModel } from "@/lib/providers/completion-models";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { performMcpUpload } from "@/lib/files/mcp-upload";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { closeQueueConnections } from "@/lib/queue/queues";
import { parseFileRef } from "@/lib/mcp/tools/file-workbench/file-ref";
import "@/mcp-templates";

const DIM = 1536;
const CSV = ["n,dept", "a,Eng", "b,Eng", "c,Sales", "d,Sales", "e,Mkt"].join("\n");

function uuidOf(fileId: string): string {
  return parseFileRef(fileId).uuid;
}

let worker: Worker;

beforeAll(() => {
  worker = startExecWorker();
});

afterAll(async () => {
  await worker.close();
  await closeExecQueueConnections();
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, embedding_cache, completion_model, provider_credential, uploaded_file, staged_file RESTART IDENTITY CASCADE`,
  );
});

async function uploadAndGetStorageKey(slug: string): Promise<string> {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  const model = await createEmbeddingModel({
    name: `${slug}-model`,
    providerCredentialId: cred.id,
    modelName: "fake-embed-1536",
    dim: DIM,
  });
  const chat = await createCompletionModel({
    name: `${slug}-chat`,
    providerCredentialId: cred.id,
    modelName: "gpt-4o-mini",
  });
  const server = await createMcpServerFromTemplate({
    slug,
    name: `WB ${slug}`,
    templateId: "file-workbench",
    parameterValues: { embedding_model_id: model.id, completion_model_id: chat.id },
  });
  const file = new File([CSV], "t.csv", { type: "text/csv" });
  const upload = await performMcpUpload(server.slug, `sess-${slug}`, file);
  await processFileIngest(uuidOf(upload.file_id));
  const [row] = await db
    .select({ storageKey: uploadedFile.storageKey })
    .from(uploadedFile)
    .where(eq(uploadedFile.id, uuidOf(upload.file_id)));
  return row!.storageKey;
}

function spec(storageKey: string, sqlText: string): ExecQueryJobData {
  return { storageKey, sql: sqlText, explainOnly: false, ...tabularQueryLimits() };
}

describe("exec worker (tabular query isolation)", () => {
  it("dispatches a query to the worker and returns rows", async () => {
    const storageKey = await uploadAndGetStorageKey("exec-ok");
    const result = await dispatchExecQuery(spec(storageKey, "SELECT COUNT(*) AS n FROM t"));
    expect(Number(result.rows[0]![0])).toBe(5);
  });

  it("surfaces a DuckDB rejection message across the worker boundary", async () => {
    const storageKey = await uploadAndGetStorageKey("exec-bad");
    await expect(dispatchExecQuery(spec(storageKey, "SELECT nope FROM t"))).rejects.toThrow(
      /nope|not found|column|binder/i,
    );
  });

  it("executeTabularQuery routes through the worker when EXEC_INLINE is off", async () => {
    const storageKey = await uploadAndGetStorageKey("exec-seam");
    process.env.EXEC_INLINE = "false";
    _resetConfigCache();
    try {
      const result = await executeTabularQuery({
        storageKey,
        sql: "SELECT dept, COUNT(*) AS c FROM t GROUP BY dept",
      });
      expect(result.rows.length).toBe(3);
    } finally {
      delete process.env.EXEC_INLINE;
      _resetConfigCache();
    }
  });

  it("request/reply ceiling rejects when no worker handles the job", async () => {
    // A throwaway queue with no consumer — waitUntilFinished must time out.
    const name = "exec-test-noworker";
    const q = new Queue(name, { connection: redisConnection() });
    const ev = new QueueEvents(name, { connection: redisConnection().duplicate() });
    try {
      await expect(runJobAndWait(q, ev, "noop", { x: 1 }, { ttlMs: 800 })).rejects.toThrow();
    } finally {
      await ev.close();
      await q.obliterate({ force: true }).catch(() => {});
      await q.close();
    }
  });
});
