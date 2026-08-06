/**
 * OAuth-mode endpoints narrow their corpus per verified end-user via the
 * backing grant's ABAC bindings (`mcp_server.grant_id`). A JWT whose `roles`
 * claim matches a binding sees only the bound collections; a JWT with no
 * matching role falls back to `unmappedUserAccess` (here: none → nothing).
 *
 * Exercised through `resolveMcpServerForRequest` directly, so the assertion is
 * on the resolved `keyCeiling` rather than on rendered tool output.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { seedCollectionWithEndpoint as createCollectionWithPairedMcp } from "../helpers/seed-collection";
import { createApiKey } from "@/lib/auth/api-keys";
import { createMcpServerFromTemplate, resolveMcpServerForRequest } from "@/lib/mcp/mcp-servers";
import { addResourceTags } from "@/lib/resource-tags";
import { _resetApiKeyAuthCache } from "@/lib/auth/api-key-auth-cache";
import { _resetDiscoveryCache } from "@/lib/auth/oauth/discovery";
import { _resetConfigCache } from "@/lib/config";
import { closeQueueConnections } from "@/lib/queue/queues";
import { startMockIdp, type MockIdp } from "../helpers/mock-idp";
import "@/mcp-templates";

const BASE_URL = "http://localhost:3001";
const HR_TAG = "team-hr";

let idp: MockIdp;

beforeAll(() => {
  process.env.PUBLIC_BASE_URL = BASE_URL;
});

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  _resetDiscoveryCache();
  _resetApiKeyAuthCache();
  idp = await startMockIdp();
  process.env.OAUTH_ISSUER = idp.issuer;
  process.env.OAUTH_DEFAULT_SCOPES = "";
  process.env.OAUTH_ROLES_CLAIM = "roles";
  _resetConfigCache();
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, api_key_collection, api_key_user_binding, resource_tag, collection, embedding_model, provider_credential RESTART IDENTITY CASCADE`,
  );
});

afterEach(async () => {
  await idp.close();
  delete process.env.OAUTH_ISSUER;
  delete process.env.OAUTH_DEFAULT_SCOPES;
  delete process.env.OAUTH_ROLES_CLAIM;
  _resetConfigCache();
  _resetApiKeyAuthCache();
});

/** Two collections (hr is tagged), a grant scoped to both with an hr-role → hr-tag binding. */
async function seed() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "narrow-cred",
    apiKey: "sk-test-narrow-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "narrow-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: 3,
  });
  const hr = await createCollectionWithPairedMcp({
    slug: "hr",
    name: "HR",
    embeddingModelId: model.id,
  });
  const pub = await createCollectionWithPairedMcp({
    slug: "public",
    name: "Public",
    embeddingModelId: model.id,
  });
  await addResourceTags([
    // ABAC bindings resolve `scope='domain'` tags only.
    {
      resourceType: "collection",
      resourceId: hr.collection.id,
      key: HR_TAG,
      label: "HR",
      scope: "domain",
    },
  ]);
  const grant = await createApiKey({
    name: "oauth backing grant",
    surfaces: ["mcp"],
    collectionIds: [hr.collection.id, pub.collection.id],
    bindings: [{ claimType: "role", claimValue: "hr-staff", tagKey: HR_TAG }],
    // unmappedUserAccess defaults to "none": a verified user matching no
    // binding sees nothing.
  });
  const server = await createMcpServerFromTemplate({
    slug: "oauth-narrowed",
    name: "Grounding (oauth, scoped)",
    templateId: "grounding",
    parameterValues: {
      organization_name: "Sundsvalls kommun",
      language: "sv-SE",
      timezone: "Europe/Stockholm",
      extra_context: "",
    },
    auth: { mode: "oauth", requiredScopes: null, grantId: grant.id },
  });
  return { hrId: hr.collection.id, pubId: pub.collection.id, slug: server.slug };
}

function request(slug: string, bearer: string): Request {
  return new Request(`${BASE_URL}/mcp/${slug}`, {
    method: "POST",
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
  });
}

describe("oauth endpoint narrows the corpus by the backing grant's bindings", () => {
  it("a JWT with the bound role is narrowed to exactly the bound collection", async () => {
    const { hrId, slug } = await seed();
    const token = await idp.signToken({
      sub: "alice",
      audience: `${BASE_URL}/mcp/${slug}`,
      extraClaims: { roles: ["hr-staff"] },
    });

    const resolved = await resolveMcpServerForRequest(slug, request(slug, token));
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.keyCeiling?.collectionIds).toEqual([hrId]);
  });

  it("a JWT matching no binding falls back to unmappedUserAccess (none → no collections)", async () => {
    const { slug } = await seed();
    const token = await idp.signToken({
      sub: "bob",
      audience: `${BASE_URL}/mcp/${slug}`,
      extraClaims: { roles: ["unrelated"] },
    });

    const resolved = await resolveMcpServerForRequest(slug, request(slug, token));
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.keyCeiling?.collectionIds).toEqual([]);
  });
});
