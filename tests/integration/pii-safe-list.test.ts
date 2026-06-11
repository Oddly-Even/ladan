/**
 * The PII safe list end to end:
 *
 *   1. `addPiiSafeValueCommand` canonicalizes the input, upserts the row,
 *      marks the affected documents stale (GIN containment probe) and lands
 *      an audit row.
 *   2. The remask pass reconverges those documents: counts exclude the safe
 *      value, masking leaves it readable.
 *   3. New ingests see the safe value immediately (counts + mask).
 *   4. `removePiiSafeValueCommand` reverses all of it.
 *   5. The register reads (`listPiiIdentifiers`, `listDocumentsForPiiValue`)
 *      surface identifiers with safe status and the per-value document list.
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
import {
  addPiiSafeValueCommand,
  listPiiIdentifierDocumentsCommand,
  listPiiIdentifiersCommand,
  removePiiSafeValueCommand,
} from "@/lib/commands/compliance";
import { invalidatePiiSafeSetCache } from "@/lib/pii/safe-list";
import { remaskDocuments } from "@/lib/pii/remask";
import { maskConfigKey, PII_MASK_TOKENS } from "@/lib/pii/scan";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { closeQueueConnections } from "@/lib/queue/queues";

const DIM = 1536;
const PII_TEXT = "Sökanden 19121212-1212 nås på tolvan@example.se.";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, pii_safe_value, audit_log RESTART IDENTITY CASCADE`,
  );
  // Each test starts from an empty safe list, not a previous test's cache.
  invalidatePiiSafeSetCache();
});

function adminCtx(): AuthzContext {
  return makeAuthzContext({
    actorKind: "operator",
    actorRef: "user-admin",
    ability: abilityForRole("admin"),
  });
}

function editorCtx(): AuthzContext {
  return makeAuthzContext({
    actorKind: "operator",
    actorRef: "user-editor",
    ability: abilityForRole("editor"),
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
  const [row] = await db
    .select({ id: collection.id })
    .from(collection)
    .where(eq(collection.slug, c.slug))
    .limit(1);
  if (!row) throw new Error("test setup: collection missing");
  return { slug: c.slug, collectionId: row.id };
}

const deps = { embeddingModelFactory: () => deterministicEmbedder(DIM) };

async function loadDoc(id: string) {
  const [doc] = await db
    .select({
      maskedText: sourceDocument.maskedText,
      piiCounts: sourceDocument.piiCounts,
      piiMatches: sourceDocument.piiMatches,
      piiMaskConfig: sourceDocument.piiMaskConfig,
    })
    .from(sourceDocument)
    .where(eq(sourceDocument.id, id));
  if (!doc) throw new Error("doc missing");
  return doc;
}

describe("PII safe list", () => {
  it("vetting a value resyncs existing documents in both directions", async () => {
    const { slug } = await bootstrap("safe-flow");
    const source = await createPushDataSourceForCollection(slug, { name: "Push" });
    const outcome = await upsertPushDocumentRaw(source.id, {
      externalId: "doc-1",
      text: PII_TEXT,
    });

    // Baseline: pnr masked, both kinds counted, matches store canonical values.
    let doc = await loadDoc(outcome.id);
    expect(doc.maskedText).toContain(PII_MASK_TOKENS.personnummer);
    expect(doc.piiCounts).toEqual({ personnummer: 1, email: 1 });
    expect(doc.piiMatches).toEqual({
      personnummer: ["19121212-1212"],
      email: ["tolvan@example.se"],
    });

    // Vet the pnr — entered in a different spelling than the canonical form.
    const added = await addPiiSafeValueCommand(adminCtx(), {
      kind: "personnummer",
      value: "191212121212",
      comment: "Dokumentationsexempel",
    });
    expect(added.value).toBe("19121212-1212");
    expect(added.affectedDocuments).toBe(1);

    // The mutation marked the document stale; the remask pass reconverges it.
    doc = await loadDoc(outcome.id);
    expect(doc.piiMaskConfig).toBeNull();
    await remaskDocuments(deps);
    doc = await loadDoc(outcome.id);
    expect(doc.piiMaskConfig).toBe(maskConfigKey());
    // The safe pnr is readable again (nothing else is masked by default) and
    // no longer counted; the raw matches keep it findable.
    expect(doc.maskedText).toBeNull();
    expect(doc.piiCounts).toEqual({ email: 1 });
    expect(doc.piiMatches).toEqual({
      personnummer: ["19121212-1212"],
      email: ["tolvan@example.se"],
    });

    // Removing the safe value brings flagging and masking back.
    const removed = await removePiiSafeValueCommand(adminCtx(), added.id);
    expect(removed.affectedDocuments).toBe(1);
    await remaskDocuments(deps);
    doc = await loadDoc(outcome.id);
    expect(doc.maskedText).toContain(PII_MASK_TOKENS.personnummer);
    expect(doc.piiCounts).toEqual({ personnummer: 1, email: 1 });

    // Both mutations are audited.
    const audits = await db
      .select({ action: auditLog.action, result: auditLog.result })
      .from(auditLog);
    const actions = audits.map((a) => a.action);
    expect(actions).toContain("admin.pii.safe_value.create");
    expect(actions).toContain("admin.pii.safe_value.delete");
    expect(audits.every((a) => a.result === "ok")).toBe(true);
  });

  it("new ingests respect the safe list immediately", async () => {
    const { slug } = await bootstrap("safe-ingest");
    const source = await createPushDataSourceForCollection(slug, { name: "Push" });
    await addPiiSafeValueCommand(adminCtx(), {
      kind: "personnummer",
      value: "19121212-1212",
    });

    const outcome = await upsertPushDocumentRaw(source.id, {
      externalId: "doc-2",
      text: PII_TEXT,
    });
    const doc = await loadDoc(outcome.id);
    expect(doc.maskedText).toBeNull();
    expect(doc.piiCounts).toEqual({ email: 1 });
    expect(doc.piiMatches?.personnummer).toEqual(["19121212-1212"]);
  });

  it("re-adding a safe value updates the comment instead of failing", async () => {
    const first = await addPiiSafeValueCommand(adminCtx(), {
      kind: "email",
      value: "kontakt@example.se",
      comment: "Delad brevlåda",
    });
    const second = await addPiiSafeValueCommand(adminCtx(), {
      kind: "email",
      value: "Kontakt@Example.se",
      comment: "Uppdaterad motivering",
    });
    expect(second.id).toBe(first.id);
    const [row] = await db.select().from(piiSafeValue);
    expect(row?.comment).toBe("Uppdaterad motivering");
  });

  it("rejects invalid values and non-admin callers", async () => {
    // Validation and the authz gate both fail before any async work starts.
    expect(() =>
      addPiiSafeValueCommand(adminCtx(), { kind: "personnummer", value: "123456-7890" }),
    ).toThrow(/not a valid personnummer/);
    expect(() =>
      addPiiSafeValueCommand(editorCtx(), { kind: "email", value: "a@example.se" }),
    ).toThrow();
    expect(await db.select().from(piiSafeValue)).toHaveLength(0);
  });

  it("the register lists identifiers with safe status and drills down by value", async () => {
    const { slug } = await bootstrap("safe-register");
    const source = await createPushDataSourceForCollection(slug, { name: "Push" });
    await upsertPushDocumentRaw(source.id, { externalId: "doc-a", text: PII_TEXT });
    await upsertPushDocumentRaw(source.id, {
      externalId: "doc-b",
      text: "Kontakt: tolvan@example.se",
    });
    const added = await addPiiSafeValueCommand(adminCtx(), {
      kind: "email",
      value: "tolvan@example.se",
    });

    const register = await listPiiIdentifiersCommand(adminCtx(), {});
    expect(register.total).toBe(2);
    const email = register.items.find((i) => i.kind === "email");
    const pnr = register.items.find((i) => i.kind === "personnummer");
    expect(email).toMatchObject({
      value: "tolvan@example.se",
      documentCount: 2,
      safeId: added.id,
    });
    expect(pnr).toMatchObject({ value: "19121212-1212", documentCount: 1, safeId: null });
    // Flagged identifiers sort before safe ones.
    expect(register.items[0]?.kind).toBe("personnummer");

    const filtered = await listPiiIdentifiersCommand(adminCtx(), { kind: "email", search: "tolv" });
    expect(filtered.total).toBe(1);

    // Drill-down accepts any spelling of the value.
    const docs = await listPiiIdentifierDocumentsCommand(adminCtx(), {
      kind: "email",
      value: "Tolvan@Example.se",
    });
    expect(docs.total).toBe(2);
    expect(docs.items.map((d) => d.externalId).sort()).toEqual(["doc-a", "doc-b"]);
    expect(docs.items[0]).toMatchObject({ collectionSlug: slug, dataSourceKind: "push" });
  });
});
