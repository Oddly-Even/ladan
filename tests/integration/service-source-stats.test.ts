/**
 * Tabular-content detection behind the Dataset-capability hint: uploaded
 * CSV/XLSX files count by MIME (so still-queued uploads fire the hint),
 * failed uploads and non-tabular files don't, and the count is scoped to the
 * given collections.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { uploadedFile } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { countTabularFiles } from "@/lib/services/source-stats";
import { closeQueueConnections } from "@/lib/queue/queues";

afterAll(async () => {
  await closeQueueConnections();
});

let colA: string;
let colB: string;
let modelId: string;

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE uploaded_file, collection, embedding_model, provider_credential RESTART IDENTITY CASCADE`,
  );
  const cred = await createProviderCredential({
    kind: "openai",
    label: "stats-cred",
    apiKey: "sk-test-stats-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "stats-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: 3,
  });
  modelId = model.id;
  const a = await createCollection({ slug: "stats-a", name: "Stats A", embeddingModelId: modelId });
  const b = await createCollection({ slug: "stats-b", name: "Stats B", embeddingModelId: modelId });
  colA = a.id;
  colB = b.id;
});

function file(
  collectionId: string,
  name: string,
  mimeType: string,
  status: "queued" | "processing" | "ready" | "failed",
) {
  return {
    collectionId,
    name,
    mimeType,
    sizeBytes: 100,
    status,
    embeddingModelId: modelId,
    storageKey: `tests/stats/${name}`,
  };
}

describe("countTabularFiles", () => {
  it("counts non-failed CSV/XLSX uploads in the given collections only", async () => {
    await db
      .insert(uploadedFile)
      .values([
        file(colA, "queued.csv", "text/csv", "queued"),
        file(colA, "processing.csv", "text/csv", "processing"),
        file(
          colA,
          "ready.xlsx",
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "ready",
        ),
        file(colA, "broken.csv", "text/csv", "failed"),
        file(colA, "handbok.pdf", "application/pdf", "ready"),
        file(colB, "other.csv", "text/csv", "ready"),
      ]);

    await expect(countTabularFiles([colA])).resolves.toBe(3);
    await expect(countTabularFiles([colA, colB])).resolves.toBe(4);
    await expect(countTabularFiles([colB])).resolves.toBe(1);
    await expect(countTabularFiles([])).resolves.toBe(0);
  });
});
