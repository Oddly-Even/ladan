/**
 * The bundle engine end to end: install → drift → clean update → conflict →
 * the three resolutions → removal.
 *
 * The two behaviours worth guarding hardest are both about NOT surprising the
 * operator:
 *
 *  - "Behåll er version" advances the BASE. The operator keeps their edit and
 *    is not asked again unless upstream moves again. That single mechanic is
 *    what stops this becoming dpkg-conffile nagging.
 *  - A declined group stays declined. Its future members are not auto-added by
 *    a later version.
 */
import { generateKeyPairSync, sign as signBytes } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, like } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  auditLog,
  bundle,
  bundlePublisher,
  catalogEntry,
  recipe,
  tagVocabulary,
} from "@/lib/db/schema";
import { abilityForRole } from "@/lib/auth/rbac";
import { makeAuthzContext } from "@/lib/auth/authz-context";
import { writeBundleArchive } from "@/lib/bundles/archive";
import { fingerprintResource } from "@/lib/bundles/fingerprint";
import { manifestDigest, type BundleManifest } from "@/lib/bundles/manifest";
import { keyFingerprint } from "@/lib/bundles/trust";
import { invalidateRecipeCache, loadRecipeRows } from "@/lib/recipes/store";
import { resolveStoredRecipes } from "@/lib/recipes/resolve";
import {
  applyBundleUpdatesCommand,
  installBundleCommand,
  listBundlesCommand,
  loadBundleCommand,
  previewBundleCommand,
  previewBundleRemovalCommand,
  removeBundleCommand,
  resolveBundleReviewCommand,
  stageBundleUpdateCommand,
  trustBundlePublisherCommand,
} from "@/lib/commands/bundles";
import { syncBuiltinCatalogEntries } from "@/lib/source-catalog/sync";
import { closeQueueConnections } from "@/lib/queue/queues";

const ADMIN = makeAuthzContext({
  actorKind: "operator",
  actorRef: "00000000-0000-0000-0000-000000000001",
  ability: abilityForRole("admin"),
});

afterAll(async () => {
  await closeQueueConnections();
});

const signer = (() => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const der = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  const raw = der.subarray(der.length - 32).toString("base64");
  return { privateKey, publicKeyB64: raw, fingerprint: keyFingerprint(raw) };
})();

type RecipeContent = { command: string; title: string; body: string; requiresTools: string[] };

function recipeResource(key: string, content: RecipeContent, group = "recept") {
  return {
    kind: "recipe",
    key,
    group,
    title: content.title,
    sha256: fingerprintResource("recipe", content),
    data: { id: key.replace(/^recipe:/, ""), ...content },
  };
}

function tagResource(key: string, label: string, group = "taggar") {
  const content = { key: label.toLowerCase(), label, description: null, facet: null };
  return {
    kind: "tag-vocab",
    key,
    group,
    title: label,
    sha256: fingerprintResource("tag-vocab", content),
    data: content,
  };
}

function manifestFor(
  version: string,
  resources: BundleManifest["resources"],
  groups = [
    { key: "recept", name: "Recept" },
    { key: "taggar", name: "Taggordlista" },
  ],
): BundleManifest {
  return {
    manifestVersion: 1,
    id: "se.oddlyeven.test",
    version,
    name: "Testpaket",
    description: "Ett paket för testerna.",
    publisher: { name: "Test AB", keyFingerprint: signer.fingerprint },
    groups,
    resources,
  };
}

async function archiveFor(manifest: BundleManifest): Promise<string> {
  const bytes = await writeBundleArchive({
    manifest,
    signature: signBytes(null, manifestDigest(manifest), signer.privateKey),
  });
  return Buffer.from(bytes).toString("base64");
}

const V1_OVERVIEW: RecipeContent = {
  command: "/lägesbild",
  title: "Lägesbild",
  body: "Ge en lägesbild om {{ämne}}.",
  requiresTools: ["overview"],
};
const V2_OVERVIEW: RecipeContent = {
  ...V1_OVERVIEW,
  body: "Ge en uppdaterad lägesbild om {{ämne}}, med källor.",
};

beforeEach(async () => {
  await db.delete(bundle);
  await db.delete(bundlePublisher);
  await db.delete(recipe);
  await db.delete(tagVocabulary);
  invalidateRecipeCache();
  // The install-audit assertions below count rows for one operator action, so
  // they only hold when this file's own earlier runs (and any neighbour sharing
  // the worker database) have not left `admin.bundle.*` rows behind.
  await db.delete(auditLog).where(like(auditLog.action, "admin.bundle.%"));
  // Drop rows a previous test CLAIMED for a bundle: the builtin reconcile below
  // leaves claimed rows untouched by design, so without this the claim would
  // outlive this file and leak into every other reader of the catalog.
  await db.delete(catalogEntry).where(eq(catalogEntry.source, "bundle"));
  await syncBuiltinCatalogEntries(db);
  await trustBundlePublisherCommand(ADMIN, {
    name: "Test AB",
    publicKey: signer.publicKeyB64,
    fingerprint: signer.fingerprint,
  });
});

describe("install", () => {
  it("verifies the signature, applies the selected groups, and DECLINES the rest", async () => {
    const manifest = manifestFor("1.0.0", [
      recipeResource("recipe:overview", V1_OVERVIEW),
      tagResource("tag:bygglov", "Bygglov"),
    ]);
    const archiveBase64 = await archiveFor(manifest);

    const plan = await previewBundleCommand(ADMIN, { archiveBase64 });
    expect(plan.signature).toMatchObject({ ok: true });
    expect(plan.groups.map((g) => g.key)).toEqual(["recept", "taggar"]);
    expect(plan.groups.every((g) => g.selectedByDefault)).toBe(true);

    const result = await installBundleCommand(ADMIN, {
      archiveBase64,
      selectedGroups: ["recept"],
      acknowledgeUnverified: false,
    });
    expect(result).toMatchObject({ applied: 1, declined: 1 });

    // The recipe landed as a bundle-owned overlay row and reaches the effective list.
    invalidateRecipeCache();
    const rows = await loadRecipeRows();
    const effective = resolveStoredRecipes("sv", rows);
    expect(effective.find((r) => r.id === "overview")?.body).toBe(V1_OVERVIEW.body);
    const [row] = await db.select().from(recipe).where(eq(recipe.id, "overview"));
    expect(row).toMatchObject({ source: "bundle" });

    // The declined group wrote nothing.
    expect(await db.select().from(tagVocabulary)).toHaveLength(0);

    const detail = await loadBundleCommand(ADMIN, { bundleId: result.bundleId });
    expect(detail?.bundle.signatureState).toBe("verified");
    expect(detail?.resources.find((r) => r.resourceKey === "tag:bygglov")?.state).toBe("declined");

    // One audited act for one operator action.
    const audits = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "admin.bundle.install"));
    expect(audits).toHaveLength(1);
  });

  it("refuses an unverified bundle unless the air-gap import is acknowledged", async () => {
    const manifest = manifestFor("1.0.0", [recipeResource("recipe:overview", V1_OVERVIEW)]);
    const unsigned = Buffer.from(await writeBundleArchive({ manifest })).toString("base64");

    await expect(
      installBundleCommand(ADMIN, {
        archiveBase64: unsigned,
        selectedGroups: ["recept"],
        acknowledgeUnverified: false,
      }),
    ).rejects.toThrow(/signature not verified/);

    const result = await installBundleCommand(ADMIN, {
      archiveBase64: unsigned,
      selectedGroups: ["recept"],
      acknowledgeUnverified: true,
    });
    const detail = await loadBundleCommand(ADMIN, { bundleId: result.bundleId });
    expect(detail?.bundle.signatureState).toBe("unverified_acknowledged");
    expect(detail?.bundle.acknowledgedBy).toBe(ADMIN.actorRef);
  });

  it("skips an unknown resource kind instead of failing the install", async () => {
    const manifest = manifestFor("1.0.0", [
      recipeResource("recipe:overview", V1_OVERVIEW),
      {
        kind: "service-blueprint",
        key: "svc:future",
        group: "recept",
        title: "Från en nyare version",
        sha256: "f".repeat(64),
        data: {},
      },
    ]);
    const archiveBase64 = await archiveFor(manifest);
    const plan = await previewBundleCommand(ADMIN, { archiveBase64 });
    expect(plan.unsupportedKinds).toEqual(["service-blueprint"]);

    const result = await installBundleCommand(ADMIN, {
      archiveBase64,
      selectedGroups: ["recept"],
      acknowledgeUnverified: false,
    });
    expect(result.applied).toBe(1);
    expect(result.skipped[0]).toMatchObject({ key: "svc:future" });
    expect(result.skipped[0]?.reason).toMatch(/newer Ladan/);
  });

  it("claims a builtin catalog entry by id — an ownership transfer, not a conflict", async () => {
    const claimed = {
      kind: "feed",
      provider: "Riksdagen",
      label: "Riksdagen – SFS (paketversion)",
      description: "Paketet äger nu den här posten.",
      sectors: ["nationell"],
      feedUrl: "https://data.riksdagen.se/dokumentlista/?doktyp=sfs&utformat=rss",
    };
    const manifest = manifestFor(
      "1.0.0",
      [
        {
          kind: "source-entry",
          key: "riksdagen-sfs",
          group: "katalog",
          title: claimed.label,
          sha256: fingerprintResource("source-entry", claimed),
          data: { id: "riksdagen-sfs", ...claimed },
        },
      ],
      [{ key: "katalog", name: "Källkatalog" }],
    );
    await installBundleCommand(ADMIN, {
      archiveBase64: await archiveFor(manifest),
      selectedGroups: ["katalog"],
      acknowledgeUnverified: false,
    });

    const [row] = await db.select().from(catalogEntry).where(eq(catalogEntry.id, "riksdagen-sfs"));
    expect(row).toMatchObject({ source: "bundle", label: claimed.label });

    // The builtin reconcile must now leave the claimed row alone.
    await syncBuiltinCatalogEntries(db);
    const [after] = await db
      .select()
      .from(catalogEntry)
      .where(eq(catalogEntry.id, "riksdagen-sfs"));
    expect(after?.label).toBe(claimed.label);
    expect(after?.source).toBe("bundle");
  });
});

describe("the three-way update engine", () => {
  async function installV1(): Promise<string> {
    const result = await installBundleCommand(ADMIN, {
      archiveBase64: await archiveFor(
        manifestFor("1.0.0", [
          recipeResource("recipe:overview", V1_OVERVIEW),
          tagResource("tag:bygglov", "Bygglov"),
        ]),
      ),
      selectedGroups: ["recept", "taggar"],
      acknowledgeUnverified: false,
    });
    return result.bundleId;
  }

  const v2 = () =>
    manifestFor("2.0.0", [
      recipeResource("recipe:overview", V2_OVERVIEW),
      tagResource("tag:bygglov", "Bygglov"),
    ]);

  it("upstream changed + local untouched ⇒ clean update, applied in one batch", async () => {
    const bundleId = await installV1();
    const staged = await stageBundleUpdateCommand(ADMIN, {
      archiveBase64: await archiveFor(v2()),
    });
    expect(staged).toMatchObject({ cleanUpdates: 1, conflicts: 0 });

    // Staging alone never writes content: updates are not silent.
    invalidateRecipeCache();
    expect(
      resolveStoredRecipes("sv", await loadRecipeRows()).find((r) => r.id === "overview")?.body,
    ).toBe(V1_OVERVIEW.body);

    const applied = await applyBundleUpdatesCommand(ADMIN, { bundleId });
    expect(applied).toMatchObject({ applied: 1, remainingConflicts: 0, finished: true });
    invalidateRecipeCache();
    expect(
      resolveStoredRecipes("sv", await loadRecipeRows()).find((r) => r.id === "overview")?.body,
    ).toBe(V2_OVERVIEW.body);

    const detail = await loadBundleCommand(ADMIN, { bundleId });
    expect(detail?.bundle.installedVersion).toBe("2.0.0");
    expect(detail?.bundle.availableVersion).toBeNull();
  });

  it("upstream changed + local edited ⇒ conflict, routed to the review queue", async () => {
    const bundleId = await installV1();
    await db
      .update(recipe)
      .set({ body: "Vår egen lydelse om {{ämne}}." })
      .where(eq(recipe.id, "overview"));
    invalidateRecipeCache();

    const staged = await stageBundleUpdateCommand(ADMIN, {
      archiveBase64: await archiveFor(v2()),
    });
    expect(staged).toMatchObject({ cleanUpdates: 0, conflicts: 1 });

    const detail = await loadBundleCommand(ADMIN, { bundleId });
    expect(detail?.drift?.resources.find((r) => r.resourceKey === "recipe:overview")?.outcome).toBe(
      "conflict",
    );
    expect((await listBundlesCommand(ADMIN))[0]?.needsReview).toBe(1);
  });

  it('"Behåll er version" keeps the local text AND advances the base', async () => {
    const bundleId = await installV1();
    const ours = "Vår egen lydelse om {{ämne}}.";
    await db.update(recipe).set({ body: ours }).where(eq(recipe.id, "overview"));
    invalidateRecipeCache();
    await stageBundleUpdateCommand(ADMIN, { archiveBase64: await archiveFor(v2()) });

    const resolved = await resolveBundleReviewCommand(ADMIN, {
      bundleId,
      resourceKey: "recipe:overview",
      resolution: "keep",
    });
    expect(resolved).toMatchObject({ remainingConflicts: 0, finished: true });

    // Our text survived…
    invalidateRecipeCache();
    expect(
      resolveStoredRecipes("sv", await loadRecipeRows()).find((r) => r.id === "overview")?.body,
    ).toBe(ours);

    // …and re-staging the SAME upstream version no longer asks: the base moved.
    // (Re-staging 2.0.0 is refused as not-newer, so 3.0.0 with the same content
    // stands in for "the operator sees the next release".)
    const v3 = manifestFor("3.0.0", [
      recipeResource("recipe:overview", V2_OVERVIEW),
      tagResource("tag:bygglov", "Bygglov"),
    ]);
    const staged = await stageBundleUpdateCommand(ADMIN, { archiveBase64: await archiveFor(v3) });
    expect(staged).toMatchObject({ cleanUpdates: 0, conflicts: 0 });
  });

  it('"Använd utgivarens version" adopts and the local edit is replaced', async () => {
    const bundleId = await installV1();
    await db.update(recipe).set({ body: "Vår lydelse." }).where(eq(recipe.id, "overview"));
    invalidateRecipeCache();
    await stageBundleUpdateCommand(ADMIN, { archiveBase64: await archiveFor(v2()) });

    await resolveBundleReviewCommand(ADMIN, {
      bundleId,
      resourceKey: "recipe:overview",
      resolution: "adopt",
    });
    invalidateRecipeCache();
    expect(
      resolveStoredRecipes("sv", await loadRecipeRows()).find((r) => r.id === "overview")?.body,
    ).toBe(V2_OVERVIEW.body);
  });

  it('"Behåll permanent" detaches — the resource leaves the engine for good', async () => {
    const bundleId = await installV1();
    await db.update(recipe).set({ body: "Vår lydelse." }).where(eq(recipe.id, "overview"));
    invalidateRecipeCache();
    await stageBundleUpdateCommand(ADMIN, { archiveBase64: await archiveFor(v2()) });

    await resolveBundleReviewCommand(ADMIN, {
      bundleId,
      resourceKey: "recipe:overview",
      resolution: "detach",
    });
    const detail = await loadBundleCommand(ADMIN, { bundleId });
    expect(detail?.resources.find((r) => r.resourceKey === "recipe:overview")?.state).toBe(
      "detached",
    );

    // Invisible to every LATER comparison too — that is what "permanently"
    // means. A third version changing it again produces no drift entry at all.
    const v3 = manifestFor("3.0.0", [
      recipeResource("recipe:overview", { ...V2_OVERVIEW, body: "Ännu en lydelse." }),
      tagResource("tag:bygglov", "Bygglov"),
    ]);
    await stageBundleUpdateCommand(ADMIN, { archiveBase64: await archiveFor(v3) });
    const later = await loadBundleCommand(ADMIN, { bundleId });
    expect(later?.drift?.resources.some((r) => r.resourceKey === "recipe:overview")).toBe(false);
  });

  it("a locally deleted resource is respected as restorable, never silently reinstalled", async () => {
    const bundleId = await installV1();
    await db.delete(recipe).where(eq(recipe.id, "overview"));
    invalidateRecipeCache();
    await stageBundleUpdateCommand(ADMIN, { archiveBase64: await archiveFor(v2()) });

    const detail = await loadBundleCommand(ADMIN, { bundleId });
    expect(detail?.drift?.resources.find((r) => r.resourceKey === "recipe:overview")?.outcome).toBe(
      "restorable",
    );
    await applyBundleUpdatesCommand(ADMIN, { bundleId });
    invalidateRecipeCache();
    expect(await db.select().from(recipe).where(eq(recipe.id, "overview"))).toHaveLength(0);
  });

  it("an obsolete PRISTINE resource is auto-removed; a modified one is kept and detached", async () => {
    const bundleId = await installV1();
    // Upstream drops both; only the untouched one may disappear.
    await db.update(recipe).set({ body: "Vår lydelse." }).where(eq(recipe.id, "overview"));
    invalidateRecipeCache();
    const dropped = manifestFor("2.0.0", [tagResource("tag:nytt", "Nytt")]);
    await stageBundleUpdateCommand(ADMIN, { archiveBase64: await archiveFor(dropped) });
    await applyBundleUpdatesCommand(ADMIN, { bundleId });

    // The edited recipe survived, detached.
    expect(await db.select().from(recipe).where(eq(recipe.id, "overview"))).toHaveLength(1);
    const detail = await loadBundleCommand(ADMIN, { bundleId });
    expect(detail?.resources.find((r) => r.resourceKey === "recipe:overview")?.state).toBe(
      "detached",
    );
    // The pristine tag was dropped with its resource row.
    expect(detail?.resources.some((r) => r.resourceKey === "tag:bygglov")).toBe(false);
  });

  it("a NEW member of a DECLINED group is not auto-added", async () => {
    const install = await installBundleCommand(ADMIN, {
      archiveBase64: await archiveFor(
        manifestFor("1.0.0", [
          recipeResource("recipe:overview", V1_OVERVIEW),
          tagResource("tag:bygglov", "Bygglov"),
        ]),
      ),
      selectedGroups: ["recept"],
      acknowledgeUnverified: false,
    });
    const v2WithNewTag = manifestFor("2.0.0", [
      recipeResource("recipe:overview", V1_OVERVIEW),
      tagResource("tag:bygglov", "Bygglov"),
      tagResource("tag:detaljplan", "Detaljplan"),
    ]);
    await stageBundleUpdateCommand(ADMIN, { archiveBase64: await archiveFor(v2WithNewTag) });
    await applyBundleUpdatesCommand(ADMIN, { bundleId: install.bundleId });

    expect(await db.select().from(tagVocabulary)).toHaveLength(0);
  });
});

describe("removal", () => {
  it("previews first: pristine deleted, edited kept and detached", async () => {
    const install = await installBundleCommand(ADMIN, {
      archiveBase64: await archiveFor(
        manifestFor("1.0.0", [
          recipeResource("recipe:overview", V1_OVERVIEW),
          tagResource("tag:bygglov", "Bygglov"),
        ]),
      ),
      selectedGroups: ["recept", "taggar"],
      acknowledgeUnverified: false,
    });
    await db.update(recipe).set({ body: "Vår lydelse." }).where(eq(recipe.id, "overview"));
    invalidateRecipeCache();

    const preview = await previewBundleRemovalCommand(ADMIN, { bundleId: install.bundleId });
    expect(preview?.deleted.map((d) => d.resourceKey)).toEqual(["tag:bygglov"]);
    expect(preview?.keptModified.map((d) => d.resourceKey)).toEqual(["recipe:overview"]);

    await removeBundleCommand(ADMIN, {
      bundleId: install.bundleId,
      removeInstalledSources: false,
    });
    expect(await db.select().from(bundle)).toHaveLength(0);
    expect(await db.select().from(tagVocabulary)).toHaveLength(0);
    // The operator's edit survives the bundle that introduced it.
    expect(await db.select().from(recipe).where(eq(recipe.id, "overview"))).toHaveLength(1);
  });
});
