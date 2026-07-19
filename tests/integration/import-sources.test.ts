/**
 * Bulk crawl-source import command (`importCrawlSourcesCommand`).
 *
 *   1. Collection import: creates one crawl_source per unique URL, dedups a
 *      repeated URL into `reused`, lands every source as a manual plain crawl
 *      (the operator sets the real mode later), and writes exactly one
 *      `admin.crawl_source.import` audit row for the whole batch.
 *   2. Orphan import (no collection): stages sources unlinked — no
 *      collection_source rows.
 *   3. Resilience: a per-row failure (here, an unknown target collection) is
 *      collected into `failed` and never aborts the batch or throws.
 *   4. RBAC: a viewer is denied before any work or audit row.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, collectionSource, crawlSource } from "@/lib/db/schema";
import { makeAuthzContext, AuthzError, type AuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { importCrawlSourcesCommand } from "@/lib/commands/imports";
import { ImportCrawlSourcesSchema } from "@/lib/schemas/import-source";
import { closeQueueConnections } from "@/lib/queue/queues";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, audit_log RESTART IDENTITY CASCADE`,
  );
});

function ctx(role: "admin" | "viewer"): AuthzContext {
  return makeAuthzContext({
    actorKind: "operator",
    actorRef: `user-${role}`,
    ability: abilityForRole(role),
  });
}

async function makeCollection(slug: string): Promise<string> {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  const model = await createEmbeddingModel({
    name: `${slug}-model`,
    providerCredentialId: cred.id,
    modelName: `embedding-${slug}`,
    dim: DIM,
  });
  const c = await createCollection({
    slug,
    name: `Collection ${slug}`,
    embeddingModelId: model.id,
  });
  return c.slug;
}

/** Parse through the real schema so the test exercises defaults + validation. */
function input(rows: unknown[], startCrawlNow = false) {
  return ImportCrawlSourcesSchema.parse({ rows, startCrawlNow });
}

describe("importCrawlSourcesCommand", () => {
  it("creates manual crawls into a collection, dedups, and writes one audit row", async () => {
    const slug = await makeCollection("import-happy");

    const result = await importCrawlSourcesCommand(
      ctx("admin"),
      slug,
      input([
        { url: "https://example.com/import-a" },
        { url: "https://example.com/import-b" },
        // Repeat of the first URL → reused, not a second row.
        { url: "https://example.com/import-a" },
      ]),
    );

    expect(result.created).toBe(2);
    expect(result.reused).toBe(1);
    expect(result.failed).toBe(0);
    expect(result.startedRuns).toBe(0);

    const sources = await db.select().from(crawlSource);
    expect(sources).toHaveLength(2);
    // Every imported source is a manual plain crawl by default.
    expect(sources.every((s) => s.crawlType === "crawl")).toBe(true);
    expect(sources.every((s) => s.autoRefresh === false)).toBe(true);

    // Exactly one batch audit row for the whole import.
    const audit = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "admin.crawl_source.import"));
    expect(audit).toHaveLength(1);
    expect(audit[0]!.result).toBe("ok");
    expect(audit[0]!.actorRef).toBe("user-admin");
    expect((audit[0]!.params as { count?: number }).count).toBe(3);
  });

  it("stages sources unlinked when no collection is given", async () => {
    const result = await importCrawlSourcesCommand(
      ctx("admin"),
      null,
      input([{ url: "https://example.com/orphan-a" }, { url: "https://example.com/orphan-b" }]),
    );

    expect(result.created).toBe(2);
    expect(result.reused).toBe(0);

    const sources = await db.select().from(crawlSource);
    expect(sources).toHaveLength(2);
    // Orphan import creates no collection links.
    const links = await db.select().from(collectionSource);
    expect(links).toHaveLength(0);
  });

  it("collects per-row failures without aborting the batch", async () => {
    const result = await importCrawlSourcesCommand(
      ctx("admin"),
      "does-not-exist",
      input([{ url: "https://example.com/x" }, { url: "https://example.com/y" }]),
    );

    expect(result.created).toBe(0);
    expect(result.failed).toBe(2);
    expect(result.results.every((r) => r.status === "failed")).toBe(true);

    // The batch still completed → one audit row, result ok.
    const audit = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "admin.crawl_source.import"));
    expect(audit).toHaveLength(1);
    expect(audit[0]!.result).toBe("ok");
  });

  it("denies a viewer before any work or audit row", async () => {
    const slug = await makeCollection("import-rbac");

    await expect(
      importCrawlSourcesCommand(ctx("viewer"), slug, input([{ url: "https://example.com/z" }])),
    ).rejects.toThrow(AuthzError);

    const sources = await db.select().from(crawlSource);
    expect(sources).toHaveLength(0);
    const audit = await db.select().from(auditLog);
    expect(audit).toHaveLength(0);
  });
});
