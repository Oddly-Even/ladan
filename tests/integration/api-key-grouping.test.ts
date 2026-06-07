/**
 * Grant grouping + tagging: the origin/group columns and the freeform
 * `resource_tag` tags that drive the `/api-keys` list navigation. Verifies the
 * server-side query layer (grouped buckets with counts + pagination, the
 * Ungrouped bucket, in-group + flat pages, the OR-within facet filters), the
 * create plumbing (origin/group/tags), and the set-grouping / set-tags commands
 * with their audit coverage.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog } from "@/lib/db/schema";
import {
  createApiKey,
  listApiKeyGroups,
  listApiKeyOrigins,
  listApiKeysInGroup,
  listApiKeysPage,
  listApiKeyTagOptions,
  revokeApiKey,
} from "@/lib/auth/api-keys";
import { setApiKeyGroupingCommand, setApiKeyTagsCommand } from "@/lib/commands/api-keys";
import { addResourceTags, listResourceTagsById, replaceResourceTags } from "@/lib/resource-tags";
import { authzFromActor } from "@/lib/auth/authz-context";
import { closeQueueConnections } from "@/lib/queue/queues";

const operator = authzFromActor({
  kind: "operator",
  userId: "00000000-0000-0000-0000-000000000001",
  role: "admin",
});

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE api_key, api_key_mcp_server, api_key_collection, resource_tag, audit_log RESTART IDENTITY CASCADE`,
  );
});

type MakeOpts = {
  origin?: string;
  groupLabel?: string | null;
  tags?: { key: string; label: string }[];
};

async function make(name: string, opts: MakeOpts = {}) {
  return createApiKey({ name, scopeKind: "all", ...opts });
}

const PAGE = { offset: 0, limit: 50 };

describe("listApiKeyGroups", () => {
  it("buckets by group, counts, orders by size, and keeps the Ungrouped (null) bucket", async () => {
    await make("a1", { groupLabel: "Alpha" });
    await make("a2", { groupLabel: "Alpha" });
    await make("b1", { groupLabel: "Beta" });
    await make("u1"); // no group → Ungrouped

    const { groups, totalGroups } = await listApiKeyGroups("group", {}, PAGE);
    expect(totalGroups).toBe(3);
    expect(groups[0]).toEqual({ key: "Alpha", count: 2 });
    // Beta (1) and the null bucket (1) tie on count; null sorts last.
    expect(groups.map((g) => g.key)).toEqual(["Alpha", "Beta", null]);
    expect(groups.find((g) => g.key === null)?.count).toBe(1);
  });

  it("paginates the groups (totalGroups counts all buckets)", async () => {
    await make("a", { groupLabel: "Alpha" });
    await make("b", { groupLabel: "Beta" });
    await make("c", { groupLabel: "Gamma" });

    const page1 = await listApiKeyGroups("group", {}, { offset: 0, limit: 2 });
    expect(page1.groups).toHaveLength(2);
    expect(page1.totalGroups).toBe(3);
    const page2 = await listApiKeyGroups("group", {}, { offset: 2, limit: 2 });
    expect(page2.groups).toHaveLength(1);
  });

  it("buckets by origin", async () => {
    await make("e1", { origin: "eneo", groupLabel: "X" });
    await make("e2", { origin: "eneo", groupLabel: "Y" });
    await make("m1", { origin: "manual" });

    const { groups } = await listApiKeyGroups("origin", {}, PAGE);
    expect(groups).toContainEqual({ key: "eneo", count: 2 });
    expect(groups).toContainEqual({ key: "manual", count: 1 });
  });
});

describe("listApiKeysInGroup + listApiKeysPage", () => {
  it("returns the grants of one group and the Ungrouped bucket", async () => {
    await make("a1", { groupLabel: "Alpha" });
    await make("a2", { groupLabel: "Alpha" });
    await make("u1");

    const alpha = await listApiKeysInGroup("group", "Alpha", {}, PAGE);
    expect(alpha.total).toBe(2);
    expect(alpha.rows.map((r) => r.name).sort()).toEqual(["a1", "a2"]);

    const ungrouped = await listApiKeysInGroup("group", null, {}, PAGE);
    expect(ungrouped.total).toBe(1);
    expect(ungrouped.rows[0]?.name).toBe("u1");
  });

  it("filters by origin facet (OR within), status, and search — AND across", async () => {
    await make("eneo active", { origin: "eneo" });
    const revoked = await make("eneo revoked", { origin: "eneo" });
    await revokeApiKey(revoked.id);
    await make("owui active", { origin: "openwebui" });

    // origin OR-within: eneo|openwebui → all three.
    expect((await listApiKeysPage({ origins: ["eneo", "openwebui"] }, PAGE)).total).toBe(3);
    // AND status active → drops the revoked one.
    expect((await listApiKeysPage({ origins: ["eneo"], status: "active" }, PAGE)).total).toBe(1);
    expect((await listApiKeysPage({ status: "revoked" }, PAGE)).total).toBe(1);
    // search over name.
    expect((await listApiKeysPage({ query: "owui" }, PAGE)).total).toBe(1);
  });

  it("filters by tag via EXISTS (OR within the tag facet)", async () => {
    await make("excel", { tags: [{ key: "excel", label: "Excel" }] });
    await make("pdf", { tags: [{ key: "pdf", label: "PDF" }] });
    await make("untagged");

    expect((await listApiKeysPage({ tagKeys: ["excel"] }, PAGE)).total).toBe(1);
    expect((await listApiKeysPage({ tagKeys: ["excel", "pdf"] }, PAGE)).total).toBe(2);
    // tags are hydrated onto the row.
    const { rows } = await listApiKeysPage({ tagKeys: ["excel"] }, PAGE);
    expect(rows[0]?.tags).toEqual([{ key: "excel", label: "Excel", kind: "user" }]);
  });
});

describe("facet option lists", () => {
  it("lists distinct origins and distinct tag options", async () => {
    await make("a", { origin: "eneo", tags: [{ key: "excel", label: "Excel" }] });
    await make("b", { origin: "manual", tags: [{ key: "excel", label: "Excel" }] });
    await make("c", { origin: "eneo" });

    expect(await listApiKeyOrigins()).toEqual(["eneo", "manual"]);
    expect(await listApiKeyTagOptions()).toEqual([{ key: "excel", label: "Excel" }]);
  });
});

describe("createApiKey grouping plumbing", () => {
  it("defaults origin to 'manual' and writes group + tags", async () => {
    const plain = await make("plain");
    const { rows } = await listApiKeysPage({}, PAGE);
    expect(rows.find((r) => r.id === plain.id)?.origin).toBe("manual");

    const k = await make("grouped", {
      origin: "eneo",
      groupLabel: "Sales 2024",
      tags: [{ key: "sales", label: "Sales" }],
    });
    const tags = await listResourceTagsById("api_key", k.id);
    expect(tags.map((t) => t.label)).toEqual(["Sales"]);
  });
});

describe("set-grouping / set-tags commands", () => {
  it("setApiKeyGroupingCommand patches origin/group and writes an audit row", async () => {
    const k = await make("k", { origin: "manual", groupLabel: null });
    await setApiKeyGroupingCommand(operator, k.id, { origin: "eneo", groupLabel: "Sales" });

    const { rows } = await listApiKeysInGroup("group", "Sales", {}, PAGE);
    expect(rows.map((r) => r.id)).toContain(k.id);
    expect(rows[0]?.origin).toBe("eneo");

    const audit = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "admin.api_key.set_grouping"), eq(auditLog.targetId, k.id)));
    expect(audit).toHaveLength(1);
  });

  it("setApiKeyTagsCommand replaces the tag set wholesale + audits", async () => {
    const k = await make("k", { tags: [{ key: "old", label: "Old" }] });
    await setApiKeyTagsCommand(operator, k.id, { tags: ["New", "Fresh"] });

    const tags = await listResourceTagsById("api_key", k.id);
    expect(tags.map((t) => t.label).sort()).toEqual(["Fresh", "New"]);
    expect(tags.find((t) => t.label === "Old")).toBeUndefined();

    const audit = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "admin.api_key.set_tags"), eq(auditLog.targetId, k.id)));
    expect(audit).toHaveLength(1);
  });

  it("replaceResourceTags leaves a different resource's tags untouched", async () => {
    const k = await make("k", { tags: [{ key: "a", label: "A" }] });
    const otherId = "11111111-1111-1111-1111-111111111111";
    await addResourceTags([
      { resourceType: "collection", resourceId: otherId, key: "keep", label: "Keep" },
    ]);

    await replaceResourceTags("api_key", k.id, [{ key: "b", label: "B" }]);

    expect((await listResourceTagsById("api_key", k.id)).map((t) => t.label)).toEqual(["B"]);
    expect((await listResourceTagsById("collection", otherId)).map((t) => t.label)).toEqual([
      "Keep",
    ]);
  });
});
