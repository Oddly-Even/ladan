/**
 * Goal-funnel "Reach": one-click expose of a knowledge space to a configured
 * downstream chat integration. The single highest-risk behavior is that exposing
 * a NEW collection must UNION its paired endpoint with whatever the connection
 * already exposes — never replace — so prior collections stay reachable. Asserted
 * for BOTH bespoke integrations (OpenWebUI and Eneo), plus audit coverage.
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
import {
  createConnection as createEneoConnection,
  getConnectionPublic as getEneoConnection,
} from "@/lib/eneo/connection";
import { exposeCollectionToOpenWebUiCommand } from "@/lib/commands/openwebui";
import { exposeCollectionToEneoCommand } from "@/lib/commands/eneo";
import { stubOpenWebUi } from "../helpers/openwebui-stub";
// Side-effect: register the `knowledge` template (paired endpoints are knowledge-template servers).
import "@/mcp-templates";

const ADMIN = makeAuthzContext({
  actorKind: "operator",
  actorRef: "00000000-0000-0000-0000-000000000001",
  ability: abilityForRole("admin"),
});

/** Stateful in-memory Eneo covering the MCP-server registration surface pairing drives. */
function stubEneo() {
  const servers = new Map<string, Record<string, unknown>>();
  let seq = 0;
  const fn = vi.fn(async (rawUrl: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    const json = (b: unknown, status = 200) =>
      ({ ok: status < 300, status, text: async () => JSON.stringify(b ?? null) }) as Response;
    const rel = new URL(rawUrl).pathname.replace("/api/v1", "");

    if (rel === "/mcp-servers/") {
      if (method === "POST") {
        const id = `e${++seq}`;
        const server = { id, ...(body as Record<string, unknown>) };
        servers.set(id, server);
        return json({ server, connection: { success: true, tools_discovered: 1 } });
      }
      return json([...servers.values()]); // GET list
    }
    if (/^\/mcp-servers\/settings\/[^/]+\/$/.test(rel) && method === "POST") return json(null);
    if (/^\/mcp-servers\/[^/]+\/tools\/sync\/$/.test(rel) && method === "POST") {
      return json({ new_tools: [{}], unchanged_count: 0 });
    }
    if (/^\/mcp-servers\/[^/]+\/tools\/review\/approve-all\/$/.test(rel) && method === "POST") {
      return json(null);
    }
    const idOp = rel.match(/^\/mcp-servers\/([^/]+)\/$/);
    if (idOp) {
      const id = decodeURIComponent(idOp[1]!);
      if (method === "POST") {
        servers.set(id, { ...servers.get(id), ...(body as Record<string, unknown>), id });
        return json(servers.get(id));
      }
      if (method === "DELETE") {
        servers.delete(id);
        return json(null);
      }
    }
    return json({}, 404);
  });
  vi.stubGlobal("fetch", fn);
  return { servers: () => [...servers.values()] };
}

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

describe("expose collection — Eneo", () => {
  it("unions the new collection's endpoint with the already-exposed set (never replaces) and audits", async () => {
    stubEneo();
    const conn = await createEneoConnection({
      label: "Prod Eneo",
      baseUrl: "https://eneo.example.org",
      serviceKey: "svc-key-xyz",
    });

    await exposeCollectionToEneoCommand(ADMIN, {
      collectionSlug: collA.slug,
      connectionId: conn.id,
    });
    await exposeCollectionToEneoCommand(ADMIN, {
      collectionSlug: collB.slug,
      connectionId: conn.id,
    });

    // Both collections' endpoints stay registered in Eneo — B did not drop A.
    const persisted = await getEneoConnection(conn.id);
    const slugs = (persisted?.eneoConfig?.exposed ?? []).map((e) => e.slug).sort();
    expect(slugs).toEqual([collA.serverSlug, collB.serverSlug].sort());

    // The (re-minted) callback key's ceiling covers both spaces.
    const scope = await loadApiKeyWithScope(persisted!.callbackApiKeyId!);
    expect(scope?.collectionIds).toHaveLength(2);

    expect(await auditCount("admin.eneo_connection.pair", conn.id)).toBe(2);
  });
});
