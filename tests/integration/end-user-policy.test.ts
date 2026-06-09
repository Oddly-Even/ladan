/**
 * End-user (subject) policy enforcement at the auth seam
 * (`resolveMcpServerForRequest`). Drives a real api_key-mode MCP server + a
 * grant carrying a per-grant user policy, and asserts the resolver:
 *   - ignores forwarded headers unless the grant opts in (`trustForwardedUser`);
 *   - populates `identity` (assurance `asserted`) from the chosen header profile;
 *   - denies on denylist / requireUser / assurance floor / tenant / source-IP.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import {
  createApiKey,
  loadApiKeyBindings,
  narrowCollectionCeilingForSubject,
  type ApiKeyCeiling,
  type UserPolicyInput,
} from "@/lib/auth/api-keys";
import { resolveMcpServerForRequest } from "@/lib/mcp/mcp-servers";
import { addResourceTags } from "@/lib/resource-tags";
import { resolveForwardedSubject } from "@/lib/auth/identity/resolve-subject";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

const DIM = 1536;
const SLUG = "policy-knowledge";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, api_key_mcp_server, api_key_collection, api_key_user_binding, resource_tag, collection, embedding_model, embedding_cache, provider_credential RESTART IDENTITY CASCADE`,
  );
});

async function makeServer(): Promise<void> {
  const cred = await createProviderCredential({ kind: "openai", label: "P", apiKey: "sk-x" });
  const model = await createEmbeddingModel({
    name: "m",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  void model;
  await createMcpServerFromTemplate({
    slug: SLUG,
    name: "Policy knowledge",
    templateId: "knowledge",
    parameterValues: { collections: [] },
  });
}

/** A grant (scopeKind 'all', so it reaches the server) with the given user policy. */
async function grantWith(userPolicy: UserPolicyInput): Promise<string> {
  const key = await createApiKey({ name: "g", scopeKind: "all", apiAccess: true, userPolicy });
  return key.cleartext;
}

function request(token: string, headers: Record<string, string> = {}): Request {
  return new Request(`http://localhost/mcp/${SLUG}`, {
    headers: { authorization: `Bearer ${token}`, ...headers },
  });
}

describe("resolveMcpServerForRequest — end-user policy", () => {
  it("ignores forwarded headers when the grant does not trust them", async () => {
    await makeServer();
    const token = await grantWith({});
    const res = await resolveMcpServerForRequest(
      SLUG,
      request(token, { "X-OpenWebUI-User-Email": "alice@example.com" }),
    );
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.identity).toBeNull();
  });

  it("populates an asserted identity from the openwebui profile when trusted", async () => {
    await makeServer();
    const token = await grantWith({
      trustForwardedUser: true,
      forwardedHeaderProfile: "openwebui",
    });
    const res = await resolveMcpServerForRequest(
      SLUG,
      request(token, {
        "X-OpenWebUI-User-Email": "Alice@Example.com",
        "X-OpenWebUI-User-Role": "hr-admin",
      }),
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.identity?.email).toBe("alice@example.com");
      expect(res.identity?.assurance).toBe("asserted");
      expect(res.identity?.roles).toEqual(["hr-admin"]);
    }
  });

  it("denies a denylisted email (subject_forbidden → 403)", async () => {
    await makeServer();
    const token = await grantWith({
      trustForwardedUser: true,
      forwardedHeaderProfile: "openwebui",
      userDenyEmails: ["bad@example.com"],
    });
    const res = await resolveMcpServerForRequest(
      SLUG,
      request(token, { "X-OpenWebUI-User-Email": "bad@example.com" }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("subject_forbidden");
  });

  it("requires a subject when requireUser is set (subject_required → 401)", async () => {
    await makeServer();
    const token = await grantWith({
      trustForwardedUser: true,
      forwardedHeaderProfile: "openwebui",
      requireUser: true,
    });
    const res = await resolveMcpServerForRequest(SLUG, request(token));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("subject_required");
  });

  it("rejects an asserted subject below a verified assurance floor", async () => {
    await makeServer();
    const token = await grantWith({
      trustForwardedUser: true,
      forwardedHeaderProfile: "openwebui",
      minAssurance: "verified",
    });
    const res = await resolveMcpServerForRequest(
      SLUG,
      request(token, { "X-OpenWebUI-User-Email": "alice@example.com" }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("subject_forbidden");
  });

  it("enforces an eneo tenant allowlist and exposes roles", async () => {
    await makeServer();
    const token = await grantWith({
      trustForwardedUser: true,
      forwardedHeaderProfile: "eneo",
      allowedTenants: ["tenant-ok"],
    });
    const allowed = await resolveMcpServerForRequest(
      SLUG,
      request(token, {
        "X-Eneo-User-Email": "u@kommun.se",
        "X-Eneo-Role": "hr-admin, employee",
        "X-Eneo-Tenant-Id": "tenant-ok",
      }),
    );
    expect(allowed.ok).toBe(true);
    if (allowed.ok) expect(allowed.identity?.roles).toEqual(["hr-admin", "employee"]);

    const blocked = await resolveMcpServerForRequest(
      SLUG,
      request(token, {
        "X-Eneo-User-Email": "u@kommun.se",
        "X-Eneo-Tenant-Id": "tenant-other",
      }),
    );
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.code).toBe("subject_forbidden");
  });

  it("gates on a source-IP allowlist", async () => {
    await makeServer();
    const token = await grantWith({ ipAllowCidrs: ["10.0.0.0/8"] });
    const ok = await resolveMcpServerForRequest(
      SLUG,
      request(token, { "x-forwarded-for": "10.1.2.3" }),
    );
    expect(ok.ok).toBe(true);
    const blocked = await resolveMcpServerForRequest(
      SLUG,
      request(token, { "x-forwarded-for": "192.168.1.1" }),
    );
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.code).toBe("subject_forbidden");
  });
});

describe("ABAC — role/group → collection-tag bindings narrow the ceiling", () => {
  const OPEN_CEILING: ApiKeyCeiling = {
    collectionIds: null,
    capabilities: null,
    toolExposure: "flat",
  };

  async function makeModel(): Promise<string> {
    const cred = await createProviderCredential({ kind: "openai", label: "P", apiKey: "sk-x" });
    const model = await createEmbeddingModel({
      name: "m",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: DIM,
    });
    return model.id;
  }

  function eneoSubject(role: string) {
    return resolveForwardedSubject(
      new Request("http://localhost/mcp/x", {
        headers: { "X-Eneo-User-Email": "u@kommun.se", "X-Eneo-Role": role },
      }),
      "eneo",
    );
  }

  /** The bindings/unmapped axes narrowCollectionCeilingForSubject takes. */
  async function grantAxes(apiKeyId: string, unmappedUserAccess: "none" | "ceiling" = "none") {
    return { bindings: await loadApiKeyBindings(apiKeyId), unmappedUserAccess };
  }

  it("maps a role to its tagged collections, intersected with the grant ceiling", async () => {
    const modelId = await makeModel();
    const hr = await createCollection({ slug: "hr", name: "HR", embeddingModelId: modelId });
    const pub = await createCollection({ slug: "pub", name: "Public", embeddingModelId: modelId });
    await addResourceTags([
      { resourceType: "collection", resourceId: hr.id, key: "hr", label: "HR", kind: "user" },
      {
        resourceType: "collection",
        resourceId: pub.id,
        key: "public",
        label: "Public",
        kind: "user",
      },
    ]);
    const key = await createApiKey({
      name: "g",
      scopeKind: "all",
      apiAccess: true,
      bindings: [
        { claimType: "role", claimValue: "hr-admin", tagKey: "hr" },
        { claimType: "role", claimValue: "employee", tagKey: "public" },
      ],
    });

    const hrAdmin = await narrowCollectionCeilingForSubject(
      await grantAxes(key.id),
      OPEN_CEILING,
      eneoSubject("hr-admin"),
    );
    expect(hrAdmin.collectionIds).toEqual([hr.id]);

    const employee = await narrowCollectionCeilingForSubject(
      await grantAxes(key.id),
      OPEN_CEILING,
      eneoSubject("employee"),
    );
    expect(employee.collectionIds).toEqual([pub.id]);
  });

  it("an unmapped user gets no collections by default, the ceiling when configured", async () => {
    const modelId = await makeModel();
    const hr = await createCollection({ slug: "hr", name: "HR", embeddingModelId: modelId });
    await addResourceTags([
      { resourceType: "collection", resourceId: hr.id, key: "hr", label: "HR", kind: "user" },
    ]);

    const denyKey = await createApiKey({
      name: "deny",
      scopeKind: "all",
      apiAccess: true,
      bindings: [{ claimType: "role", claimValue: "hr-admin", tagKey: "hr" }],
    });
    const denied = await narrowCollectionCeilingForSubject(
      await grantAxes(denyKey.id),
      OPEN_CEILING,
      eneoSubject("nobody"),
    );
    expect(denied.collectionIds).toEqual([]);

    const ceilKey = await createApiKey({
      name: "ceil",
      scopeKind: "all",
      apiAccess: true,
      userPolicy: { unmappedUserAccess: "ceiling" },
      bindings: [{ claimType: "role", claimValue: "hr-admin", tagKey: "hr" }],
    });
    const kept = await narrowCollectionCeilingForSubject(
      await grantAxes(ceilKey.id, "ceiling"),
      OPEN_CEILING,
      eneoSubject("nobody"),
    );
    expect(kept.collectionIds).toBeNull();
  });

  it("is a no-op when the grant has no bindings", async () => {
    const key = await createApiKey({ name: "g", scopeKind: "all", apiAccess: true });
    const out = await narrowCollectionCeilingForSubject(
      await grantAxes(key.id),
      OPEN_CEILING,
      eneoSubject("any"),
    );
    expect(out.collectionIds).toBeNull();
  });

  it("a collection-tag edit narrows on the very next request, with no key mutation", async () => {
    // Pins the "ABAC narrowing is never cached" contract of the bearer-auth
    // cache: tagging a new collection changes the narrowed ceiling between two
    // back-to-back requests on a warm grant entry.
    const modelId = await makeModel();
    await createMcpServerFromTemplate({
      slug: SLUG,
      name: "Policy knowledge",
      templateId: "knowledge",
      parameterValues: { collections: [] },
    });
    const hr = await createCollection({ slug: "hr", name: "HR", embeddingModelId: modelId });
    const hr2 = await createCollection({ slug: "hr2", name: "HR 2", embeddingModelId: modelId });
    await addResourceTags([
      { resourceType: "collection", resourceId: hr.id, key: "hr", label: "HR", kind: "user" },
    ]);
    const key = await createApiKey({
      name: "g",
      scopeKind: "all",
      apiAccess: true,
      userPolicy: { trustForwardedUser: true, forwardedHeaderProfile: "eneo" },
      bindings: [{ claimType: "role", claimValue: "hr-admin", tagKey: "hr" }],
    });
    const req = () =>
      new Request(`http://localhost/mcp/${SLUG}`, {
        headers: {
          authorization: `Bearer ${key.cleartext}`,
          "X-Eneo-User-Email": "u@kommun.se",
          "X-Eneo-Role": "hr-admin",
        },
      });

    const first = await resolveMcpServerForRequest(SLUG, req());
    expect(first.ok).toBe(true);
    if (first.ok) expect(first.keyCeiling?.collectionIds).toEqual([hr.id]);

    // Tag the second collection — no api_key mutation, so the grant cache
    // entry stays warm; only the live resource_tag lookup may see this.
    await addResourceTags([
      { resourceType: "collection", resourceId: hr2.id, key: "hr", label: "HR", kind: "user" },
    ]);

    const second = await resolveMcpServerForRequest(SLUG, req());
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.keyCeiling?.collectionIds?.toSorted()).toEqual([hr.id, hr2.id].toSorted());
    }
  });
});
