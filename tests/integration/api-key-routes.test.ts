/**
 * Route-level enforcement for `/api/api-keys/**`.
 *
 * The guards these handlers depend on (service ownership, the provisioned-grant
 * rotation refusal, caller-ceiling attenuation) all live in
 * `src/lib/commands/api-keys.ts` and were previously covered ONLY at the command
 * layer — the routes called the raw service module, so nothing in the suite
 * would have caught a handler that skipped them. These tests import the
 * handlers directly and assert the guards fire over HTTP.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";

// The handlers resolve an operator `AuthzContext` from the cookie session.
// Stub that adapter to land inside the handler as an authorized admin; the role
// matrix itself is covered by rbac.test.ts.
vi.mock("@/lib/auth/authz", async () => {
  const { makeAuthzContext } = await import("@/lib/auth/authz-context");
  const { abilityForRole } = await import("@/lib/auth/rbac");
  return {
    requireCanApi: async () => ({ user: null, denied: null }),
    authzFromSessionApi: async () => ({
      authz: makeAuthzContext({
        actorKind: "operator" as const,
        actorRef: "00000000-0000-4000-8000-0000000000ab",
        ability: abilityForRole("admin"),
      }),
      denied: null,
    }),
  };
});

import { GET as listKeys, POST as createKey } from "@/app/api/api-keys/route";
import { DELETE as deleteKey, PATCH as patchKey } from "@/app/api/api-keys/[id]/route";
import { POST as revokeKey } from "@/app/api/api-keys/[id]/revoke/route";
import { POST as rotateKey } from "@/app/api/api-keys/[id]/rotate/route";
import { db } from "@/lib/db/client";
import { auditLog } from "@/lib/db/schema";
import { makeAuthzContext, type AuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import { createApiKey, loadApiKeyWithScope } from "@/lib/auth/api-keys";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { recordBinding } from "@/lib/grants/target-bindings";
import {
  attachServiceChannelCommand,
  attachServiceCollectionCommand,
  createServiceCommand,
} from "@/lib/commands/services";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE service, service_collection, service_channel, grant_target_binding, api_key, api_key_collection, collection, embedding_model, provider_credential, audit_log RESTART IDENTITY CASCADE`,
  );
});

const admin = (): AuthzContext =>
  makeAuthzContext({
    actorKind: "operator",
    actorRef: "user-admin",
    ability: abilityForRole("admin"),
  });

const params = (id: string) => ({ params: Promise.resolve({ id }) });

function jsonRequest(url: string, method: string, body?: unknown): Request {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function seedCollection(): Promise<string> {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "routes-cred",
    apiKey: "sk-test-routes-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "routes-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: 3,
  });
  const collection = await createCollection({
    slug: "routes-docs",
    name: "Routes docs",
    embeddingModelId: model.id,
  });
  return collection.id;
}

/** A service with one declared collection and one direct-MCP channel. */
async function seedServiceChannel(collectionId: string): Promise<string> {
  const grant = await createApiKey({
    name: "Kanalnyckel",
    collectionIds: [collectionId],
    capabilities: ["knowledge"],
  });
  await createServiceCommand(admin(), {
    slug: "routes-tjanst",
    name: "Routes-tjänsten",
    purpose: "Svarar på frågor.",
    audience: "Handläggare",
  });
  await attachServiceCollectionCommand(admin(), "routes-tjanst", { collectionId });
  await attachServiceChannelCommand(admin(), "routes-tjanst", {
    apiKeyId: grant.id,
    mode: "direct_mcp",
  });
  return grant.id;
}

describe("service-owned grants are refused on every REST mutation", () => {
  it("refuses PATCH, DELETE, revoke and rotate with GRANT_SERVICE_OWNED", async () => {
    const collectionId = await seedCollection();
    const grantId = await seedServiceChannel(collectionId);
    const url = `http://localhost:3001/api/api-keys/${grantId}`;

    const patched = await patchKey(
      jsonRequest(url, "PATCH", { scope: { surfaces: ["mcp"] } }),
      params(grantId),
    );
    expect(patched.status).toBe(409);
    expect(((await patched.json()) as { error: string }).error).toBe("GRANT_SERVICE_OWNED");

    const revoked = await revokeKey(jsonRequest(`${url}/revoke`, "POST"), params(grantId));
    expect(revoked.status).toBe(409);
    expect(((await revoked.json()) as { error: string }).error).toBe("GRANT_SERVICE_OWNED");

    const rotated = await rotateKey(jsonRequest(`${url}/rotate`, "POST"), params(grantId));
    expect(rotated.status).toBe(409);
    expect(((await rotated.json()) as { error: string }).error).toBe("GRANT_SERVICE_OWNED");

    const deleted = await deleteKey(jsonRequest(url, "DELETE"), params(grantId));
    expect(deleted.status).toBe(409);
    expect(((await deleted.json()) as { error: string }).error).toBe("GRANT_SERVICE_OWNED");

    // The grant is untouched: still live, still scoped as the service declared.
    const after = await loadApiKeyWithScope(grantId);
    expect(after?.revokedAt).toBeNull();
    expect(after?.surfaces).toEqual(["mcp", "rest"]);
  });

  it("refuses raw rotation of a provisioned standalone grant", async () => {
    const grant = await createApiKey({ name: "Provisionerad" });
    await recordBinding({
      apiKeyId: grant.id,
      targetType: "openwebui",
      connectionId: "00000000-0000-4000-8000-0000000000cc",
      targetRef: "model-1",
      toolServerUrls: [],
      modelCreated: true,
      provisionedFingerprint: "fp-1",
    });

    const res = await rotateKey(
      jsonRequest(`http://localhost:3001/api/api-keys/${grant.id}/rotate`, "POST"),
      params(grant.id),
    );
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe("GRANT_PROVISIONED_ROTATION");
  });
});

describe("create over REST is scopeable and audited", () => {
  it("mints a scoped grant and writes one admin.api_key.create row", async () => {
    const collectionId = await seedCollection();

    const res = await createKey(
      jsonRequest("http://localhost:3001/api/api-keys", "POST", {
        name: "REST-mintad",
        surfaces: ["rest"],
        collections: [collectionId],
        capabilities: ["ingest"],
      }),
    );
    expect(res.status).toBe(201);
    const created = (await res.json()) as { id: string; cleartext: string };
    expect(created.cleartext).toMatch(/^[A-Za-z0-9_-]+$/);

    // The scope actually landed — before this route went through the command
    // layer its body could only carry name+surfaces, so every REST-created
    // grant was unrestricted over every collection.
    const stored = await loadApiKeyWithScope(created.id);
    expect(stored?.collectionIds).toEqual([collectionId]);
    expect(stored?.capabilities).toEqual(["ingest"]);
    expect(stored?.surfaces).toEqual(["rest"]);

    const rows = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "admin.api_key.create"));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.result).toBe("ok");
    expect(rows[0]?.actorKind).toBe("operator");
  });

  it("rejects an unknown collection id rather than minting a broken ceiling", async () => {
    const res = await createKey(
      jsonRequest("http://localhost:3001/api/api-keys", "POST", {
        name: "Trasig",
        collections: ["00000000-0000-4000-8000-0000000000dd"],
      }),
    );
    // 400, not 404: the URL is fine, the body references a collection that
    // does not exist.
    expect(res.status).toBe(400);
  });
});

describe("PATCH splits its two mutations into two audit rows", () => {
  it("writes admin.api_key.update and admin.api_key.set_scope separately", async () => {
    const grant = await createApiKey({ name: "Byt namn och omfång" });

    const res = await patchKey(
      jsonRequest(`http://localhost:3001/api/api-keys/${grant.id}`, "PATCH", {
        name: "Nytt namn",
        scope: { surfaces: ["mcp"] },
      }),
      params(grant.id),
    );
    expect(res.status).toBe(200);

    const stored = await loadApiKeyWithScope(grant.id);
    expect(stored?.name).toBe("Nytt namn");
    expect(stored?.surfaces).toEqual(["mcp"]);

    const actions = (await db.select().from(auditLog)).map((r) => r.action).sort();
    expect(actions).toContain("admin.api_key.update");
    expect(actions).toContain("admin.api_key.set_scope");
  });
});

describe("read paths", () => {
  it("lists grants", async () => {
    await createApiKey({ name: "En" });
    await createApiKey({ name: "Två" });
    const res = await listKeys(jsonRequest("http://localhost:3001/api/api-keys", "GET"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: unknown[] };
    expect(body.items).toHaveLength(2);
  });

  it("404s an unknown grant on delete", async () => {
    const res = await deleteKey(
      jsonRequest("http://localhost:3001/api/api-keys/x", "DELETE"),
      params("00000000-0000-4000-8000-0000000000ee"),
    );
    expect(res.status).toBe(404);
  });
});
