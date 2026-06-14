/**
 * Operator-plane domain scoping (department blast-radius, single-tenant).
 *
 * A `scoped_editor` is confined to the collections tagged with the `dept:*`
 * keys they hold in `user_domain`. This proves the boundary holds across the
 * Collection + Source read and write surfaces that Phase 1 covers:
 *
 *   - reads: `listCollections` / `listCollectionsWithStats` / `loadCollectionScoped`
 *     and `listAllDataSources` omit foreign-domain rows; shared (untagged)
 *     collections stay visible.
 *   - writes: every mutating command on a foreign-domain (or shared) collection
 *     / source throws `AuthzError`; own-domain mutations succeed.
 *   - create: a scoped operator must file a new collection under one of their
 *     own domains.
 *   - a `scoped_editor` with zero domains sees nothing and can mutate nothing.
 *   - an admin (unscoped) is unaffected.
 *
 * The web action and the management MCP op both call these same commands, so
 * this command-layer matrix covers both view layers at once.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { user, userDomain } from "@/lib/db/schema";
import { makeAuthzContext, AuthzError, type AuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import { resolveDomainScope, UNSCOPED } from "@/lib/auth/domain-scope";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import {
  createCollectionWithPairedMcp,
  listCollectionsWithStats,
  loadCollectionScoped,
} from "@/lib/providers/collections";
import { listAllDataSources } from "@/lib/data-sources/data-sources";
import { addResourceTags } from "@/lib/resource-tags";
import {
  createCollectionCommand,
  deleteCollectionCommand,
  listCollectionsCommand,
  setCollectionDomainsCommand,
  setCollectionTagsCommand,
  updateCollectionCommand,
} from "@/lib/commands/collections";
import { createSourceCommand } from "@/lib/commands/sources";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, provider_credential, resource_tag, "user", user_domain, data_source, crawl_source, collection_source RESTART IDENTITY CASCADE`,
  );
});

async function makeDefaultEmbeddingModel() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Domain scope test",
    apiKey: "sk-test-XXXX",
  });
  // The first embedding model registered becomes the deployment default, which
  // `createCollectionWithPairedMcp` resolves when no model id is passed.
  return createEmbeddingModel({
    name: "Test embedding model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
}

/** Create a collection and optionally file it under a `dept:*` domain. */
async function makeCollection(slug: string, domainKey?: string) {
  const { collection: row } = await createCollectionWithPairedMcp({ slug, name: slug });
  if (domainKey) {
    await addResourceTags([
      { resourceType: "collection", resourceId: row.id, key: domainKey, label: domainKey },
    ]);
  }
  return row;
}

async function makeScopedUser(domainKeys: string[]): Promise<AuthzContext> {
  const [u] = await db
    .insert(user)
    .values({
      username: `scoped-${domainKeys.join("-") || "none"}`,
      displayName: "Scoped Operator",
      source: "local",
      passwordHash: "x",
      role: "scoped_editor",
    })
    .returning({ id: user.id });
  const userId = u!.id;
  if (domainKeys.length > 0) {
    await db.insert(userDomain).values(domainKeys.map((domainKey) => ({ userId, domainKey })));
  }
  const scope = await resolveDomainScope({ id: userId, role: "scoped_editor" });
  return makeAuthzContext({
    actorKind: "operator",
    actorRef: userId,
    ability: abilityForRole("scoped_editor"),
    scope,
  });
}

const adminCtx = (): AuthzContext =>
  makeAuthzContext({
    actorKind: "operator",
    actorRef: "admin-user",
    ability: abilityForRole("admin"),
    scope: UNSCOPED,
  });

describe("operator-domain scoping", () => {
  it("reads: a scoped operator sees own-domain + shared collections, not foreign", async () => {
    await makeDefaultEmbeddingModel();
    await makeCollection("hr", "dept:hr");
    await makeCollection("it", "dept:it");
    await makeCollection("handbook"); // shared, untagged

    const hr = await makeScopedUser(["dept:hr"]);

    const viaCommand = await listCollectionsCommand(hr);
    expect(viaCommand.map((c) => c.slug).sort()).toEqual(["handbook", "hr"]);

    const viaStats = await listCollectionsWithStats(hr.scope);
    expect(viaStats.map((c) => c.slug).sort()).toEqual(["handbook", "hr"]);

    expect(await loadCollectionScoped("hr", hr.scope)).not.toBeNull();
    expect(await loadCollectionScoped("handbook", hr.scope)).not.toBeNull();
    expect(await loadCollectionScoped("it", hr.scope)).toBeNull();
  });

  it("writes: own-domain succeeds, foreign and shared throw AuthzError", async () => {
    await makeDefaultEmbeddingModel();
    await makeCollection("hr", "dept:hr");
    await makeCollection("it", "dept:it");
    await makeCollection("handbook");

    const hr = await makeScopedUser(["dept:hr"]);

    await expect(updateCollectionCommand(hr, "hr", { name: "HR space" })).resolves.toBeTruthy();
    await expect(updateCollectionCommand(hr, "it", { name: "nope" })).rejects.toBeInstanceOf(
      AuthzError,
    );
    // Shared is readable but NOT writable for a scoped operator.
    await expect(updateCollectionCommand(hr, "handbook", { name: "nope" })).rejects.toBeInstanceOf(
      AuthzError,
    );
    await expect(deleteCollectionCommand(hr, "it")).rejects.toBeInstanceOf(AuthzError);
  });

  it("create: a scoped operator must file under one of their own domains", async () => {
    await makeDefaultEmbeddingModel();
    const hr = await makeScopedUser(["dept:hr"]);

    // No domain → rejected.
    await expect(createCollectionCommand(hr, { slug: "a", name: "a" })).rejects.toBeInstanceOf(
      AuthzError,
    );
    // Foreign domain → rejected.
    await expect(
      createCollectionCommand(hr, { slug: "b", name: "b", domainKey: "dept:it" }),
    ).rejects.toBeInstanceOf(AuthzError);
    // Own domain → created and tagged into the operator's domain. The scope is a
    // per-request snapshot, so re-resolve it (as the next request would) to see
    // the new collection land inside the operator's reach.
    await expect(
      createCollectionCommand(hr, { slug: "c", name: "c", domainKey: "dept:hr" }),
    ).resolves.toBeTruthy();
    const fresh = await resolveDomainScope({ id: hr.actorRef!, role: "scoped_editor" });
    expect(await loadCollectionScoped("c", fresh)).not.toBeNull();
  });

  it("sources: create is denied in a foreign domain, allowed in own; reads are scoped", async () => {
    await makeDefaultEmbeddingModel();
    await makeCollection("hr", "dept:hr");
    await makeCollection("it", "dept:it");

    const hr = await makeScopedUser(["dept:hr"]);

    await expect(
      createSourceCommand(hr, "it", { url: "https://it.example.se", crawlType: "crawl", depth: 0 }),
    ).rejects.toBeInstanceOf(AuthzError);
    await expect(
      createSourceCommand(hr, "hr", { url: "https://hr.example.se", crawlType: "crawl", depth: 0 }),
    ).resolves.toBeTruthy();

    // Data-source listing is scoped to readable collections.
    const all = await listAllDataSources(hr.scope);
    expect(all.every((s) => s.collectionSlug !== "it")).toBe(true);
  });

  it("an admin may optionally file a new collection into a domain (delegation, normalised)", async () => {
    await makeDefaultEmbeddingModel();
    const admin = adminCtx();

    // Admin types a bare `hr` — normalised to `dept:hr` and tagged.
    await expect(
      createCollectionCommand(admin, { slug: "payroll", name: "Payroll", domainKey: "hr" }),
    ).resolves.toBeTruthy();
    // Admin leaves it blank — stays shared (untagged).
    await expect(
      createCollectionCommand(admin, { slug: "handbook", name: "Handbook" }),
    ).resolves.toBeTruthy();

    // A scoped HR operator now reaches the delegated collection but not the shared
    // one for writes.
    const hr = await makeScopedUser(["dept:hr"]);
    expect(await loadCollectionScoped("payroll", hr.scope)).not.toBeNull();
    await expect(
      updateCollectionCommand(hr, "payroll", { name: "Payroll v2" }),
    ).resolves.toBeTruthy();
    await expect(updateCollectionCommand(hr, "handbook", { name: "x" })).rejects.toBeInstanceOf(
      AuthzError,
    );
  });

  it("an admin can backfill, transfer, and multi-file an existing collection across domains", async () => {
    await makeDefaultEmbeddingModel();
    await makeCollection("handbook"); // starts shared (untagged)
    const admin = adminCtx();

    // Backfill: shared → dept:hr.
    await setCollectionDomainsCommand(admin, "handbook", { domainKeys: ["hr"] });
    const hr = await makeScopedUser(["dept:hr"]);
    expect(await loadCollectionScoped("handbook", hr.scope)).not.toBeNull();

    // Multi-file: dept:hr + dept:it (co-owned).
    await setCollectionDomainsCommand(admin, "handbook", { domainKeys: ["dept:hr", "dept:it"] });
    const it = await makeScopedUser(["dept:it"]);
    expect(await loadCollectionScoped("handbook", it.scope)).not.toBeNull();
    expect(await loadCollectionScoped("handbook", hr.scope)).not.toBeNull();

    // Transfer: away from HR entirely → only IT reaches it now.
    await setCollectionDomainsCommand(admin, "handbook", { domainKeys: ["dept:it"] });
    const hrAfter = await resolveDomainScope({ id: hr.actorRef!, role: "scoped_editor" });
    expect(await loadCollectionScoped("handbook", hrAfter)).toBeNull();
    const itAfter = await resolveDomainScope({ id: it.actorRef!, role: "scoped_editor" });
    expect(await loadCollectionScoped("handbook", itAfter)).not.toBeNull();
  });

  it("scoped operators cannot reassign domains, nor smuggle one through generic tags", async () => {
    await makeDefaultEmbeddingModel();
    await makeCollection("hr", "dept:hr");
    const hr = await makeScopedUser(["dept:hr"]);

    // Domain assignment is admin-only.
    await expect(
      setCollectionDomainsCommand(hr, "hr", { domainKeys: ["dept:hr", "dept:it"] }),
    ).rejects.toBeInstanceOf(AuthzError);
    // And a scoped operator cannot co-file via the generic tag editor either.
    await expect(
      setCollectionTagsCommand(hr, "hr", [{ key: "dept:it", label: "IT" }]),
    ).rejects.toBeInstanceOf(AuthzError);
  });

  it("a scoped operator with zero domains sees nothing and can mutate nothing", async () => {
    await makeDefaultEmbeddingModel();
    await makeCollection("hr", "dept:hr");
    await makeCollection("handbook");

    const none = await makeScopedUser([]);

    // Only shared collections are readable; no own domains.
    const visible = await listCollectionsCommand(none);
    expect(visible.map((c) => c.slug)).toEqual(["handbook"]);
    // Shared is not writable.
    await expect(updateCollectionCommand(none, "handbook", { name: "x" })).rejects.toBeInstanceOf(
      AuthzError,
    );
    await expect(updateCollectionCommand(none, "hr", { name: "x" })).rejects.toBeInstanceOf(
      AuthzError,
    );
  });

  it("an admin (unscoped) sees and mutates every collection", async () => {
    await makeDefaultEmbeddingModel();
    await makeCollection("hr", "dept:hr");
    await makeCollection("it", "dept:it");
    await makeCollection("handbook");

    const admin = adminCtx();
    const all = await listCollectionsCommand(admin);
    expect(all.map((c) => c.slug).sort()).toEqual(["handbook", "hr", "it"]);
    await expect(updateCollectionCommand(admin, "it", { name: "IT space" })).resolves.toBeTruthy();
    await expect(
      updateCollectionCommand(admin, "handbook", { name: "Handbook" }),
    ).resolves.toBeTruthy();
  });
});
