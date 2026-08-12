/**
 * Bundle #1 (`se.oddlyeven.kommun`) is a BUILD ARTIFACT of the in-repo arrays,
 * not a second copy of them. These tests hold that line:
 *
 *  - the export digests everything through the same canonicalizer apply uses,
 *    so a freshly built bundle installs and immediately reads as `unchanged`;
 *  - its catalog resource keys ARE the builtin catalog ids, so installing it
 *    claims those rows rather than duplicating them;
 *  - its recipes reproduce the coded catalog exactly.
 */
import { generateKeyPairSync } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { bundle, bundlePublisher, catalogEntry, recipe, tagVocabulary } from "@/lib/db/schema";
import { abilityForRole } from "@/lib/auth/rbac";
import { makeAuthzContext } from "@/lib/auth/authz-context";
import { buildKommunBundle, KOMMUN_BUNDLE_ID } from "@/lib/bundles/export";
import { computeBundleDrift } from "@/lib/bundles/diff";
import { declinedGroups, listBundleResources } from "@/lib/bundles/store";
import { keyFingerprint } from "@/lib/bundles/trust";
import {
  installBundleCommand,
  previewBundleCommand,
  trustBundlePublisherCommand,
} from "@/lib/commands/bundles";
import { RECIPE_DEFAULTS } from "@/lib/recipes/catalog";
import { defaultStoredRecipes, resolveStoredRecipes } from "@/lib/recipes/resolve";
import { invalidateRecipeCache, loadRecipeRows } from "@/lib/recipes/store";
import { SOURCE_CATALOG } from "@/lib/source-catalog";
import { syncBuiltinCatalogEntries } from "@/lib/source-catalog/sync";
import { closeQueueConnections } from "@/lib/queue/queues";

const ADMIN = makeAuthzContext({
  actorKind: "operator",
  actorRef: "00000000-0000-0000-0000-000000000001",
  ability: abilityForRole("admin"),
});

const signer = (() => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const der = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  const raw = der.subarray(der.length - 32).toString("base64");
  return {
    privateKeyB64: (privateKey.export({ format: "der", type: "pkcs8" }) as Buffer).toString(
      "base64",
    ),
    publicKeyB64: raw,
    fingerprint: keyFingerprint(raw),
  };
})();

async function buildSigned(version = "1.0.0") {
  const { bytes, manifest } = await buildKommunBundle({
    version,
    signingKeyBase64: signer.privateKeyB64,
    publicKeyBase64: signer.publicKeyB64,
  });
  return { archiveBase64: Buffer.from(bytes).toString("base64"), manifest };
}

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.delete(bundle);
  await db.delete(bundlePublisher);
  await db.delete(recipe);
  await db.delete(tagVocabulary);
  invalidateRecipeCache();
  await syncBuiltinCatalogEntries(db);
  await trustBundlePublisherCommand(ADMIN, {
    name: "Oddly Even AB",
    publicKey: signer.publicKeyB64,
    fingerprint: signer.fingerprint,
  });
});

describe("se.oddlyeven.kommun", () => {
  it("is built from the in-repo arrays, with catalog ids as resource keys", async () => {
    const { manifest } = await buildSigned();
    expect(manifest.id).toBe(KOMMUN_BUNDLE_ID);

    const catalogKeys = manifest.resources
      .filter((r) => r.kind === "source-entry")
      .map((r) => r.key)
      .sort();
    // Identical to the builtin ids — which is what makes install a CLAIM.
    expect(catalogKeys).toEqual(SOURCE_CATALOG.map((e) => e.id).sort());

    const recipeKeys = manifest.resources
      .filter((r) => r.kind === "recipe")
      .map((r) => r.key)
      .sort();
    expect(recipeKeys).toEqual(RECIPE_DEFAULTS.map((r) => r.id).sort());
  });

  it("verifies, installs, and claims the builtin catalog rows", async () => {
    const { archiveBase64, manifest } = await buildSigned();
    const plan = await previewBundleCommand(ADMIN, { archiveBase64 });
    expect(plan.signature).toMatchObject({ ok: true });
    expect(plan.unsupportedKinds).toEqual([]);
    expect(plan.incompatible).toBeNull();

    const result = await installBundleCommand(ADMIN, {
      archiveBase64,
      selectedGroups: manifest.groups.map((g) => g.key),
      acknowledgeUnverified: false,
    });
    expect(result.applied).toBe(manifest.resources.length);
    expect(result.skipped).toEqual([]);

    // Catalog rows are claimed, not duplicated: same count, now bundle-owned.
    const rows = await db.select().from(catalogEntry);
    expect(rows).toHaveLength(SOURCE_CATALOG.length);
    expect(rows.every((r) => r.source === "bundle")).toBe(true);

    // The recipes reproduce the coded catalog exactly (Swedish projection).
    invalidateRecipeCache();
    const effective = resolveStoredRecipes("sv", await loadRecipeRows());
    expect(effective).toEqual(defaultStoredRecipes("sv"));

    expect(await db.select().from(tagVocabulary)).not.toHaveLength(0);
  });

  it("reads as UNCHANGED right after install — the export and apply agree on the canonical", async () => {
    const { archiveBase64, manifest } = await buildSigned();
    const install = await installBundleCommand(ADMIN, {
      archiveBase64,
      selectedGroups: manifest.groups.map((g) => g.key),
      acknowledgeUnverified: false,
    });

    const drift = await computeBundleDrift({
      installedVersion: manifest.version,
      incoming: manifest,
      tracked: await listBundleResources(install.bundleId),
      declinedGroups: await declinedGroups(install.bundleId),
    });
    // Any other outcome means the publisher's digest and the local recompute
    // disagree — the exact failure mode the shared canonicalizer prevents.
    expect(drift.resources.filter((r) => r.outcome !== "unchanged")).toEqual([]);
  });

  it("the builtin catalog reconcile leaves the claimed rows alone afterwards", async () => {
    const { archiveBase64, manifest } = await buildSigned();
    await installBundleCommand(ADMIN, {
      archiveBase64,
      selectedGroups: manifest.groups.map((g) => g.key),
      acknowledgeUnverified: false,
    });
    const result = await syncBuiltinCatalogEntries(db);
    expect(result.removed).toBe(0);
    const rows = await db.select().from(catalogEntry).where(eq(catalogEntry.source, "builtin"));
    expect(rows).toHaveLength(0);
  });
});
