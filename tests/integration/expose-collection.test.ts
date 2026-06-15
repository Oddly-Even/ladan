/**
 * Goal-funnel "Reach": one-click expose of a knowledge space to a configured
 * downstream chat integration. The single highest-risk behavior is that exposing
 * a NEW collection must UNION its paired endpoint with whatever the connection
 * already exposes — never replace — so prior collections stay reachable. Asserted
 * for OpenWebUI (the one integration with a connection-wide expose path), plus
 * audit coverage. Eneo reach is per-grant provisioning, covered by
 * `eneo-provision-grant.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { apiKey, auditLog, eneoConnection, openwebuiConnection } from "@/lib/db/schema";
import { makeAuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollectionWithPairedMcp } from "@/lib/providers/collections";
import { mcpEndpointFor } from "@/lib/mcp/mcp-servers";
import { loadApiKeyWithScope } from "@/lib/auth/api-keys";
import {
  createConnection as createOpenWebUiConnection,
  getConnectionPublic as getOpenWebUiConnection,
} from "@/lib/openwebui/connection";
import { exposeCollectionToOpenWebUiCommand } from "@/lib/commands/openwebui";
import { stubOpenWebUi } from "../helpers/openwebui-stub";
// Side-effect: register the `knowledge` template (paired endpoints are knowledge-template servers).
import "@/mcp-templates";

const ADMIN = makeAuthzContext({
  actorKind: "operator",
  actorRef: "00000000-0000-0000-0000-000000000001",
  ability: abilityForRole("admin"),
});

let collA: { slug: string; serverSlug: string };
let collB: { slug: string; serverSlug: string };

async function auditCount(action: string, targetId: string): Promise<number> {
  const rows = await db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.action, action), eq(auditLog.targetId, targetId)));
  return rows.length;
}

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, api_key_collection, collection, embedding_model, provider_credential, openwebui_connection, eneo_connection RESTART IDENTITY CASCADE`,
  );
  const cred = await createProviderCredential({
    kind: "openai",
    label: "expose-cred",
    apiKey: "sk-test-expose-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "expose-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: 3,
  });
  const a = await createCollectionWithPairedMcp({
    slug: "vacation",
    name: "Vacation rules",
    embeddingModelId: model.id,
  });
  const b = await createCollectionWithPairedMcp({
    slug: "payroll",
    name: "Payroll",
    embeddingModelId: model.id,
  });
  collA = { slug: a.collection.slug, serverSlug: a.mcpServer.slug };
  collB = { slug: b.collection.slug, serverSlug: b.mcpServer.slug };
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await db.delete(openwebuiConnection);
  await db.delete(eneoConnection);
  await db.delete(apiKey);
});

describe("expose collection — OpenWebUI", () => {
  it("unions the new collection's endpoint with the already-exposed set (never replaces) and audits", async () => {
    const stub = stubOpenWebUi();
    const conn = await createOpenWebUiConnection({
      label: "Prod",
      baseUrl: "https://chat.example.org",
      adminToken: "admin-token-xyz",
    });

    // Expose A, then B.
    await exposeCollectionToOpenWebUiCommand(ADMIN, {
      collectionSlug: collA.slug,
      connectionId: conn.id,
    });
    await exposeCollectionToOpenWebUiCommand(ADMIN, {
      collectionSlug: collB.slug,
      connectionId: conn.id,
    });

    // Both endpoints remain registered as tool servers — B did not drop A.
    const urls = stub.current().map((e) => e.url);
    expect(urls).toContain(mcpEndpointFor(collA.serverSlug));
    expect(urls).toContain(mcpEndpointFor(collB.serverSlug));

    // The persisted pairing records both, and the callback key's collection
    // ceiling covers both spaces (derived from the union).
    const persisted = await getOpenWebUiConnection(conn.id);
    expect((persisted?.owuiConfig?.toolServerUrls ?? []).sort()).toEqual(
      [mcpEndpointFor(collA.serverSlug), mcpEndpointFor(collB.serverSlug)].sort(),
    );
    const scope = await loadApiKeyWithScope(persisted!.callbackApiKeyId!);
    expect(scope?.collectionIds).toHaveLength(2);

    // Each expose is audited as a pairing over the connection.
    expect(await auditCount("admin.openwebui_connection.pair", conn.id)).toBe(2);
  });
});
