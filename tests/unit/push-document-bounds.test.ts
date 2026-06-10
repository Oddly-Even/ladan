import { describe, expect, it } from "vitest";

import { MAX_DOCUMENT_CHARS, SourceDocumentUpsertSchema } from "@/lib/schemas/data-source";
import { splitText } from "@/lib/indexer/chunking";

describe("SourceDocumentUpsertSchema content caps", () => {
  it("accepts a document at the ceiling", () => {
    const res = SourceDocumentUpsertSchema.safeParse({
      externalId: "a",
      text: "x".repeat(MAX_DOCUMENT_CHARS),
    });
    expect(res.success).toBe(true);
  });

  it("rejects text over the ceiling", () => {
    const res = SourceDocumentUpsertSchema.safeParse({
      externalId: "a",
      text: "x".repeat(MAX_DOCUMENT_CHARS + 1),
    });
    expect(res.success).toBe(false);
  });

  it("rejects json whose serialization exceeds the ceiling", () => {
    const res = SourceDocumentUpsertSchema.safeParse({
      externalId: "a",
      json: { blob: "x".repeat(MAX_DOCUMENT_CHARS + 1) },
    });
    expect(res.success).toBe(false);
  });
});

describe("splitText chunk ceiling", () => {
  it("caps the chunk count for a pathological document", async () => {
    // chunkSize 1 → ~3-char chunks, so 100k chars would split into far more
    // than the ceiling without the cap.
    const chunks = await splitText("word ".repeat(20_000), { chunkSize: 1, chunkOverlap: 0 });
    expect(chunks.length).toBeLessThanOrEqual(5_000);
  });
});
