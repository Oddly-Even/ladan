/**
 * Phase-5 audit viewer: source-IP capture + hash-chain compatibility, the
 * Langfuse trace-URL builder, and the `listAuditRows` query filters.
 */
import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { db } from "@/lib/db/client";
import { auditLog } from "@/lib/db/schema";
import { recordAudit, verifyChain } from "@/lib/audit/recorder";
import { distinctAuditActions, listAuditRows } from "@/lib/audit/queries";
import { auditSourceIp, clientIpFromRequest, maskIp } from "@/lib/audit/source-ip";
import { langfuseTraceUrl } from "@/lib/audit/trace-url";
import { auditActorHref, auditTargetHref } from "@/lib/audit/resource-links";
import { _resetConfigCache } from "@/lib/config";

const ZERO = Buffer.alloc(32, 0);
const req = (headers: Record<string, string>) => new Request("http://x/", { headers });

beforeEach(async () => {
  await db.execute(sql`TRUNCATE audit_log RESTART IDENTITY`);
});

afterAll(() => {
  delete process.env.AUDIT_MASK_IP;
  delete process.env.TRUSTED_PROXY_HOPS;
  delete process.env.LANGFUSE_HOST;
  delete process.env.LANGFUSE_PROJECT_ID;
  _resetConfigCache();
});

describe("maskIp", () => {
  it("coarsens IPv4 to /24", () => {
    expect(maskIp("203.0.113.42")).toBe("203.0.113.0/24");
  });
  it("coarsens IPv6 to /48", () => {
    expect(maskIp("2001:db8:abcd:1234::1")).toBe("2001:db8:abcd::/48");
  });
  it("passes through values it doesn't recognize", () => {
    expect(maskIp("not-an-ip")).toBe("not-an-ip");
  });
});

describe("clientIpFromRequest — trusted-proxy anchored", () => {
  it("takes the hop appended by the trusted proxy (last entry with the default 1 hop)", () => {
    // "1.2.3.4" arrived from the wire (client-supplied, spoofable); the
    // trusted proxy appended the real peer "5.6.7.8".
    expect(clientIpFromRequest(req({ "x-forwarded-for": "1.2.3.4, 5.6.7.8" }))).toBe("5.6.7.8");
  });
  it("counts hops from the right when behind a 2-proxy chain", () => {
    process.env.TRUSTED_PROXY_HOPS = "2";
    _resetConfigCache();
    expect(clientIpFromRequest(req({ "x-forwarded-for": "6.6.6.6, 1.2.3.4, 10.0.0.1" }))).toBe(
      "1.2.3.4",
    );
    delete process.env.TRUSTED_PROXY_HOPS;
    _resetConfigCache();
  });
  it("returns undefined when the chain is shorter than the trusted hop count", () => {
    process.env.TRUSTED_PROXY_HOPS = "2";
    _resetConfigCache();
    expect(clientIpFromRequest(req({ "x-forwarded-for": "1.2.3.4" }))).toBeUndefined();
    delete process.env.TRUSTED_PROXY_HOPS;
    _resetConfigCache();
  });
  it("ignores forwarded headers entirely with TRUSTED_PROXY_HOPS=0 (no proxy)", () => {
    process.env.TRUSTED_PROXY_HOPS = "0";
    _resetConfigCache();
    expect(clientIpFromRequest(req({ "x-forwarded-for": "1.2.3.4" }))).toBeUndefined();
    expect(clientIpFromRequest(req({ "x-real-ip": "9.9.9.9" }))).toBeUndefined();
    delete process.env.TRUSTED_PROXY_HOPS;
    _resetConfigCache();
  });
  it("falls back to X-Real-IP when XFF is absent", () => {
    expect(clientIpFromRequest(req({ "x-real-ip": "9.9.9.9" }))).toBe("9.9.9.9");
  });
  it("returns undefined when no IP header is present", () => {
    expect(clientIpFromRequest(req({}))).toBeUndefined();
  });
});

describe("auditSourceIp — config-driven masking", () => {
  it("returns the full IP by default", () => {
    delete process.env.AUDIT_MASK_IP;
    _resetConfigCache();
    expect(auditSourceIp(req({ "x-forwarded-for": "203.0.113.5" }))).toBe("203.0.113.5");
  });
  it("coarsens when AUDIT_MASK_IP is set", () => {
    process.env.AUDIT_MASK_IP = "true";
    _resetConfigCache();
    expect(auditSourceIp(req({ "x-forwarded-for": "203.0.113.5" }))).toBe("203.0.113.0/24");
    delete process.env.AUDIT_MASK_IP;
    _resetConfigCache();
  });
  it("returns undefined when no IP is available", () => {
    expect(auditSourceIp(req({}))).toBeUndefined();
  });
});

describe("langfuseTraceUrl", () => {
  it("returns null when Langfuse is not configured", () => {
    delete process.env.LANGFUSE_HOST;
    delete process.env.LANGFUSE_PROJECT_ID;
    _resetConfigCache();
    expect(langfuseTraceUrl("abc")).toBeNull();
  });
  it("builds a browser deep-link when configured", () => {
    process.env.LANGFUSE_HOST = "http://localhost:3100";
    process.env.LANGFUSE_PROJECT_ID = "proj";
    _resetConfigCache();
    expect(langfuseTraceUrl("abc123")).toBe("http://localhost:3100/project/proj/traces/abc123");
    expect(langfuseTraceUrl(null)).toBeNull();
    delete process.env.LANGFUSE_HOST;
    delete process.env.LANGFUSE_PROJECT_ID;
    _resetConfigCache();
  });
});

describe("auditTargetHref / auditActorHref", () => {
  it("links slug-routed targets via the resolved slug", () => {
    // The configured-endpoint generation is deleted — rows stay readable, unlinked.
    expect(auditTargetHref("mcp_server", "any-id", "my-server")).toBeNull();
    expect(auditTargetHref("collection", "any-id", "kb")).toBe("/collections/kb");
    // No resolved slug → no link (we won't guess the route param).
    expect(auditTargetHref("mcp_server", "any-id", null)).toBeNull();
  });
  it("links id-routed targets with the targetId verbatim", () => {
    expect(auditTargetHref("crawl_source", "cs-1", null)).toBe("/crawls/cs-1");
    expect(auditTargetHref("data_source", "ds-1", null)).toBe("/sources/ds-1");
    expect(auditTargetHref("user", "u-1", null)).toBe("/users/u-1");
    expect(auditTargetHref("api_key", "k-1", null)).toBe("/services/matrix");
  });
  it("links provider models to the providers list", () => {
    expect(auditTargetHref("embedding_model", "m-1", null)).toBe("/providers");
    expect(auditTargetHref("completion_model", "m-1", null)).toBe("/providers");
  });
  it("returns null for types with no operator page or missing ids", () => {
    expect(auditTargetHref("source_document", "doc-1", null)).toBeNull();
    expect(auditTargetHref("crawl_run", "run-1", null)).toBeNull();
    expect(auditTargetHref(null, null, null)).toBeNull();
    expect(auditTargetHref("user", null, null)).toBeNull();
  });
  it("links the actor to its own resource page where one exists", () => {
    expect(auditActorHref("operator", "u-1")).toBe("/users/u-1");
    expect(auditActorHref("api-key", "k-1")).toBe("/services/matrix");
    expect(auditActorHref("anonymous", "srv-1")).toBeNull();
    expect(auditActorHref("operator", null)).toBeNull();
  });
});

describe("source_ip in the hash chain", () => {
  it("records the IP and stays verifiable with mixed presence (omit-when-absent)", async () => {
    await recordAudit({
      action: "mcp.tool.call",
      actorKind: "api-key",
      actorRef: "key-1",
      params: {},
      result: "ok",
      sourceIp: "203.0.113.0/24",
    });
    // No sourceIp — must hash exactly as a pre-source_ip row would, so the
    // chain across mixed rows still verifies.
    await recordAudit({
      action: "mcp.tool.call",
      actorKind: "api-key",
      actorRef: "key-2",
      params: {},
      result: "ok",
    });

    const rows = await db.select().from(auditLog).orderBy(auditLog.seq);
    expect(rows[0]!.sourceIp).toBe("203.0.113.0/24");
    expect(rows[1]!.sourceIp).toBeNull();
    expect(await verifyChain()).toEqual([]);
  });
});

describe("listAuditRows + distinctAuditActions", () => {
  async function insert(over: Partial<typeof auditLog.$inferInsert>): Promise<void> {
    await db.insert(auditLog).values({
      action: "mcp.tool.call",
      actorKind: "api-key",
      params: {},
      result: "ok",
      prevHash: ZERO,
      rowHash: ZERO,
      ...over,
    });
  }

  it("filters by action, result, free-text, and rolling period; paginates", async () => {
    await insert({ action: "mcp.tool.call", actorRef: "alpha", result: "ok" });
    await insert({ action: "admin.collection.create", actorRef: "beta", result: "error" });
    await insert({ action: "mcp.tool.call", sessionRef: "sess-xyz", result: "ok" });
    // 40 days old — outside any rolling window.
    await insert({
      action: "mcp.tool.call",
      actorRef: "old",
      ts: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000),
    });

    const all = await listAuditRows({}, { page: 1, pageSize: 25 });
    expect(all.total).toBe(4);

    const byAction = await listAuditRows(
      { action: ["admin.collection.create"] },
      {
        page: 1,
        pageSize: 25,
      },
    );
    expect(byAction.total).toBe(1);
    expect(byAction.rows[0]!.actorRef).toBe("beta");

    // Multi-select OR-matches the listed actions.
    const byActions = await listAuditRows(
      { action: ["admin.collection.create", "mcp.tool.call"] },
      { page: 1, pageSize: 25 },
    );
    expect(byActions.total).toBe(4);

    const byResult = await listAuditRows({ result: "error" }, { page: 1, pageSize: 25 });
    expect(byResult.total).toBe(1);

    const byText = await listAuditRows({ q: "xyz" }, { page: 1, pageSize: 25 });
    expect(byText.total).toBe(1);
    expect(byText.rows[0]!.sessionRef).toBe("sess-xyz");

    // Free-text also matches the action column.
    const byActionText = await listAuditRows({ q: "collection" }, { page: 1, pageSize: 25 });
    expect(byActionText.total).toBe(1);
    expect(byActionText.rows[0]!.actorRef).toBe("beta");

    const recent = await listAuditRows({ period: "30d" }, { page: 1, pageSize: 25 });
    expect(recent.total).toBe(3); // the 40-day-old row is excluded

    const firstPage = await listAuditRows({}, { page: 1, pageSize: 2 });
    expect(firstPage.rows).toHaveLength(2);
    expect(firstPage.total).toBe(4);

    const actions = await distinctAuditActions();
    expect(actions).toEqual(["admin.collection.create", "mcp.tool.call"]);
  });

  it("hides admin.audit.view by default but surfaces it when explicitly selected", async () => {
    await insert({ action: "mcp.tool.call", actorRef: "tool" });
    await insert({ action: "admin.audit.view", actorKind: "operator", actorRef: "op" });

    // Default ("all actions") view drops the auditor's own self-views.
    const def = await listAuditRows({}, { page: 1, pageSize: 25 });
    expect(def.total).toBe(1);
    expect(def.rows[0]!.action).toBe("mcp.tool.call");

    // Picking it explicitly lifts the exclusion.
    const explicit = await listAuditRows(
      { action: ["admin.audit.view"] },
      { page: 1, pageSize: 25 },
    );
    expect(explicit.total).toBe(1);
    expect(explicit.rows[0]!.actorRef).toBe("op");
  });

  it("orders newest-first by seq", async () => {
    await insert({ actorRef: "first" });
    await insert({ actorRef: "second" });
    const { rows } = await listAuditRows({}, { page: 1, pageSize: 25 });
    expect(rows[0]!.actorRef).toBe("second");
    expect(rows[1]!.actorRef).toBe("first");
  });
});
