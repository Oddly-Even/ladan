/**
 * Enterprise (SSO) channels narrow their corpus per verified end-user via the
 * channel grant's ABAC bindings. A minted token whose `roles` claim matches a
 * binding sees only the bound collections; a token with no matching role
 * falls back to `unmappedUserAccess` (here: none → nothing).
 *
 * Exercised through `resolveRuntimeChannelForRequest` directly (tokens minted
 * by the embedded AS from a mock ID-JAG), so the assertion is on the resolved
 * `keyCeiling` rather than on rendered tool output.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { POST as tokenEndpoint } from "@/app/api/oauth/token/route";
import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createApiKey } from "@/lib/auth/api-keys";
import { attachServiceChannel, createService } from "@/lib/services/store";
import { resolveRuntimeChannelForRequest } from "@/lib/runtime/resolve";
import { runtimeEndpointFor } from "@/lib/runtime/urls";
import { addResourceTags } from "@/lib/resource-tags";
import { _resetApiKeyAuthCache } from "@/lib/auth/api-key-auth-cache";
import { _resetSigningKeyCache } from "@/lib/auth/as/keys";
import { _resetDiscoveryCache } from "@/lib/auth/oauth/discovery";
import { _resetConfigCache } from "@/lib/config";
import { closeQueueConnections } from "@/lib/queue/queues";
import { startMockIdp, type MockIdp } from "../helpers/mock-idp";
import "@/mcp-templates";

const BASE_URL = "http://localhost:3001";
const CLIENT_ID = "requesting-app";
const HR_TAG = "team-hr";

let idp: MockIdp;
let ipCounter = 0;

beforeAll(() => {
  process.env.PUBLIC_BASE_URL = BASE_URL;
});

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  _resetDiscoveryCache();
  _resetSigningKeyCache();
  _resetApiKeyAuthCache();
  idp = await startMockIdp();
  process.env.IDJAG_TRUSTED_ISSUER = idp.issuer;
  process.env.OAUTH_DEFAULT_SCOPES = "";
  process.env.OAUTH_ROLES_CLAIM = "roles";
  delete process.env.OAUTH_ISSUER;
  _resetConfigCache();
  await db.execute(
    sql`TRUNCATE mcp_server, service, service_channel, api_key, api_key_collection, api_key_user_binding, resource_tag, collection, embedding_model, provider_credential RESTART IDENTITY CASCADE`,
  );
});

afterEach(async () => {
  await idp.close();
  delete process.env.IDJAG_TRUSTED_ISSUER;
  delete process.env.OAUTH_DEFAULT_SCOPES;
  delete process.env.OAUTH_ROLES_CLAIM;
  _resetConfigCache();
  _resetApiKeyAuthCache();
});

/** Two collections (hr is domain-tagged), an SSO channel whose grant carries an hr-role → hr-tag binding. */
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
  const hr = await createCollection({ slug: "hr", name: "HR", embeddingModelId: model.id });
  const pub = await createCollection({
    slug: "public",
    name: "Public",
    embeddingModelId: model.id,
  });
  await addResourceTags([
    // ABAC bindings resolve `scope='domain'` tags only.
    { resourceType: "collection", resourceId: hr.id, key: HR_TAG, label: "HR", scope: "domain" },
  ]);
  const grant = await createApiKey({
    name: "sso channel grant",
    surfaces: ["mcp"],
    collectionIds: [hr.id, pub.id],
    bindings: [{ claimType: "role", claimValue: "hr-staff", tagKey: HR_TAG }],
    // unmappedUserAccess defaults to "none": a verified user matching no
    // binding sees nothing.
  });
  const svc = await createService({ slug: "sso-narrowed", name: "SSO narrowed" });
  const channel = await attachServiceChannel(svc.id, grant.id, "sso", "managed_integration", {
    credentialMode: "enterprise_oauth",
  });
  return { hrId: hr.id, pubId: pub.id, channelRef: channel.channelRef };
}

/** Mint an access token via the embedded AS from a mock ID-JAG with the given roles. */
async function mintToken(channelRef: string, roles: string[]): Promise<string> {
  const assertion = await idp.signIdJag({
    sub: "alice@example.test",
    audience: BASE_URL,
    clientId: CLIENT_ID,
    resource: runtimeEndpointFor(channelRef),
    extraClaims: { roles },
  });
  ipCounter += 1;
  const res = await tokenEndpoint(
    new Request(`${BASE_URL}/api/oauth/token`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-forwarded-for": `10.99.0.${(ipCounter % 250) + 1}`,
      },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
        client_id: CLIENT_ID,
      }).toString(),
    }),
  );
  expect(res.status).toBe(200);
  return ((await res.json()) as { access_token: string }).access_token;
}

function request(channelRef: string, bearer: string): Request {
  return new Request(runtimeEndpointFor(channelRef), {
    method: "POST",
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
  });
}

describe("SSO channel narrows the corpus by the channel grant's bindings", () => {
  it("a token with the bound role is narrowed to exactly the bound collection", async () => {
    const { hrId, channelRef } = await seed();
    const token = await mintToken(channelRef, ["hr-staff"]);

    const resolved = await resolveRuntimeChannelForRequest(channelRef, request(channelRef, token));
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.keyCeiling?.collectionIds).toEqual([hrId]);
  });

  it("a token matching no binding falls back to unmappedUserAccess (none → no collections)", async () => {
    const { channelRef } = await seed();
    const token = await mintToken(channelRef, ["unrelated"]);

    const resolved = await resolveRuntimeChannelForRequest(channelRef, request(channelRef, token));
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.keyCeiling?.collectionIds).toEqual([]);
  });
});
