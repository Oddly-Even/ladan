/**
 * Instance-wide source-type policy:
 *
 *   1. Defaults: push is OFF out of the box, web/curated/open-data are ON.
 *   2. `setSourceTypeEnabledCommand` flips one type, audits the flip, and
 *      merges partially (untouched types keep tracking their defaults).
 *   3. The create commands are gated — a disabled type's create throws; the
 *      web UI and the management MCP share the same command, so one gate
 *      covers both surfaces.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog } from "@/lib/db/schema";
import { makeAuthzContext, type AuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { invalidateInstanceSettingsCache } from "@/lib/instance-settings/store";
import {
  listDisabledSourceTypes,
  loadSourceTypeSettings,
} from "@/lib/instance-settings/source-types";
import { setSourceTypeEnabledCommand } from "@/lib/commands/instance-settings";
import { createPushSourceCommand, createSourceCommand } from "@/lib/commands/sources";
import { createCuratedSourceCommand } from "@/lib/commands/curated";
import { closeQueueConnections } from "@/lib/queue/queues";

const COLLECTION_SLUG = "policy-yta";

afterAll(async () => {
  await db.execute(sql`TRUNCATE instance_settings RESTART IDENTITY CASCADE`);
  invalidateInstanceSettingsCache();
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE instance_settings, data_source, crawl_source, collection, embedding_model, provider_credential, audit_log RESTART IDENTITY CASCADE`,
  );
  // The settings row is module-cached — a raw TRUNCATE bypasses the write path.
  invalidateInstanceSettingsCache();
  const cred = await createProviderCredential({
    kind: "openai",
    label: "policy-cred",
    apiKey: "sk-test-policy-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "policy-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: 3,
  });
  await createCollection({ slug: COLLECTION_SLUG, name: "Policy-yta", embeddingModelId: model.id });
});

function admin(): AuthzContext {
  return makeAuthzContext({
    actorKind: "operator",
    actorRef: "user-admin",
    ability: abilityForRole("admin"),
  });
}

describe("source-type settings", () => {
  it("defaults to push OFF and everything else ON", async () => {
    await expect(loadSourceTypeSettings()).resolves.toEqual({
      web: true,
      push: false,
      curated: true,
      "open-data": true,
    });
    await expect(listDisabledSourceTypes()).resolves.toEqual(["push"]);
  });

  it("flips one type, audits, and merges partially", async () => {
    await setSourceTypeEnabledCommand(admin(), { sourceType: "push", enabled: true });
    await expect(loadSourceTypeSettings()).resolves.toMatchObject({ push: true, web: true });

    await setSourceTypeEnabledCommand(admin(), { sourceType: "web", enabled: false });
    // The earlier push flip survives the web flip (partial merge, not replace).
    await expect(loadSourceTypeSettings()).resolves.toMatchObject({ push: true, web: false });

    const audits = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "admin.instance_settings.source_type.set"));
    expect(audits).toHaveLength(2);
    expect(audits.map((row) => row.params)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sourceType: "push", enabled: true }),
        expect.objectContaining({ sourceType: "web", enabled: false }),
      ]),
    );
  });

  it("rejects push-source creation by default and allows it after enabling", async () => {
    await expect(
      createPushSourceCommand(admin(), COLLECTION_SLUG, { kind: "push", name: "Ärendehändelser" }),
    ).rejects.toThrow(/disabled on this instance/);

    await setSourceTypeEnabledCommand(admin(), { sourceType: "push", enabled: true });
    const source = await createPushSourceCommand(admin(), COLLECTION_SLUG, {
      kind: "push",
      name: "Ärendehändelser",
    });
    expect(source.id).toBeTruthy();
  });

  it("gates web and curated creation when the admin disables them", async () => {
    await setSourceTypeEnabledCommand(admin(), { sourceType: "web", enabled: false });
    await expect(
      createSourceCommand(admin(), COLLECTION_SLUG, {
        url: "https://kommun.example.test",
        crawlType: "crawl",
        depth: 0,
      }),
    ).rejects.toThrow(/disabled on this instance/);

    await setSourceTypeEnabledCommand(admin(), { sourceType: "curated", enabled: false });
    await expect(
      createCuratedSourceCommand(admin(), COLLECTION_SLUG, { kind: "curated", name: "Riktlinjer" }),
    ).rejects.toThrow(/disabled on this instance/);
  });
});
