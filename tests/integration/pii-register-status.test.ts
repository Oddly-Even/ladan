/**
 * The register reads + mutations the redesigned Compliance UI relies on:
 *
 *   1. `listPiiIdentifiers` status filter — flagged vs trusted partitions of
 *      the same corpus, with correct totals.
 *   2. `addPiiSafeValuesCommand` — the bulk "trust several in one sweep" action:
 *      canonicalizes + dedups, upserts each, sums affected documents, one audit.
 *   3. `listOccurrencesForPiiValue` — derives the in-context snippet and the
 *      nearest section heading from the document's stored raw_text.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, collection, piiSafeValue, sourceDocument } from "@/lib/db/schema";
import { makeAuthzContext, type AuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createPushDataSourceForCollection } from "@/lib/data-sources/data-sources";
import { upsertPushDocumentRaw } from "@/lib/data-sources/documents";
import { addPiiSafeValuesCommand } from "@/lib/commands/compliance";
import { listOccurrencesForPiiValue, listPiiIdentifiers } from "@/lib/pii/register";
import { invalidatePiiSafeSetCache } from "@/lib/pii/safe-list";
import { closeQueueConnections } from "@/lib/queue/queues";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, pii_safe_value, audit_log RESTART IDENTITY CASCADE`,
  );
  invalidatePiiSafeSetCache();
});

function adminCtx(): AuthzContext {
  return makeAuthzContext({
    actorKind: "operator",
    actorRef: "user-admin",
    ability: abilityForRole("admin"),
  });
}

async function bootstrap(slug: string) {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  const model = await createEmbeddingModel({
    name: `${slug}-model`,
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const c = await createCollection({
    slug,
    name: `Collection ${slug}`,
    embeddingModelId: model.id,
  });
  return c.slug;
}

describe("PII register status filter + bulk trust + occurrences", () => {
  it("partitions identifiers into flagged and trusted", async () => {
    const slug = await bootstrap("status-flow");
    const source = await createPushDataSourceForCollection(slug, { name: "Push" });
    await upsertPushDocumentRaw(source.id, {
      externalId: "doc-1",
      text: "Sökanden 19121212-1212 nås på tolvan@example.se.",
    });
    await addPiiSafeValuesCommand(adminCtx(), {
      values: [{ kind: "email", value: "tolvan@example.se" }],
    });

    const all = await listPiiIdentifiers({});
    expect(all.total).toBe(2);

    const flagged = await listPiiIdentifiers({ status: "flagged" });
    expect(flagged.total).toBe(1);
    expect(flagged.items.map((i) => i.kind)).toEqual(["personnummer"]);

    const trusted = await listPiiIdentifiers({ status: "trusted" });
    expect(trusted.total).toBe(1);
    expect(trusted.items[0]).toMatchObject({ kind: "email", value: "tolvan@example.se" });
  });

  it("bulk-trusts several values, dedups, sums affected docs, audits once", async () => {
    const slug = await bootstrap("bulk-flow");
    const source = await createPushDataSourceForCollection(slug, { name: "Push" });
    await upsertPushDocumentRaw(source.id, {
      externalId: "doc-1",
      text: "Sökanden 19121212-1212 nås på tolvan@example.se.",
    });
    await upsertPushDocumentRaw(source.id, {
      externalId: "doc-2",
      text: "Också tolvan@example.se i ett annat dokument.",
    });

    const res = await addPiiSafeValuesCommand(adminCtx(), {
      values: [
        { kind: "email", value: "Tolvan@Example.se" },
        { kind: "personnummer", value: "191212121212" },
        // Duplicate of the first after canonicalization — must collapse.
        { kind: "email", value: "tolvan@example.se" },
      ],
    });

    expect(res.added).toBe(2);
    // email matched 2 docs, pnr matched 1.
    expect(res.affectedDocuments).toBe(3);

    const safe = await db.select().from(piiSafeValue);
    expect(safe).toHaveLength(2);

    const creates = await db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(eq(auditLog.action, "admin.pii.safe_value.create"));
    expect(creates).toHaveLength(1);
  });

  it("rejects the whole batch when any value is invalid, before writing", async () => {
    expect(() =>
      addPiiSafeValuesCommand(adminCtx(), {
        values: [
          { kind: "email", value: "ok@example.se" },
          { kind: "personnummer", value: "123456-7890" },
        ],
      }),
    ).toThrow(/not a valid personnummer/);
    expect(await db.select().from(piiSafeValue)).toHaveLength(0);
  });

  it("derives an in-context snippet and the nearest heading", async () => {
    const slug = await bootstrap("occurrence-flow");
    const source = await createPushDataSourceForCollection(slug, { name: "Push" });
    const text = ["# Vägledning", "## Island", "Vinnueftirlitið nås på postur@vmst.is."].join("\n");
    await upsertPushDocumentRaw(source.id, { externalId: "doc-1", text });

    const occ = await listOccurrencesForPiiValue("email", "postur@vmst.is");
    expect(occ.total).toBe(1);
    const card = occ.items[0]!;
    expect(card.snippet?.match).toBe("postur@vmst.is");
    expect(card.snippet?.before).toContain("Vinnueftirlitið");
    expect(card.sectionLabel).toBe("Island");
  });
});
