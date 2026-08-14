/**
 * The shared actor-resolution seam: `resolveActors` (refs → display names) and
 * `loadCreators` (a resource's earliest `*.create` audit event → its creator).
 * Both back the Logs ACTOR column and the per-resource "Created by" indicator.
 */
import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { db } from "@/lib/db/client";
import { auditLog } from "@/lib/db/schema";
import { createApiKey } from "@/lib/auth/api-keys";
import { createLocalUser } from "@/lib/auth/users";
import { actorKey, resolveActors } from "@/lib/audit/actor-resolve";
import { loadCreators } from "@/lib/audit/creators";
import { closeQueueConnections } from "@/lib/queue/queues";

const ZERO = Buffer.alloc(32, 0);

async function insertEvent(over: Partial<typeof auditLog.$inferInsert>): Promise<void> {
  await db.insert(auditLog).values({
    action: "mcp.tool.call",
    actorKind: "operator",
    params: {},
    result: "ok",
    prevHash: ZERO,
    rowHash: ZERO,
    ...over,
  });
}

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE audit_log RESTART IDENTITY`);
  await db.execute(sql`TRUNCATE "user" RESTART IDENTITY CASCADE`);
  await db.execute(sql`TRUNCATE api_key RESTART IDENTITY CASCADE`);
});

describe("resolveActors", () => {
  it("names operators and grants, and leaves machine/unknown actors nameless", async () => {
    const alice = await createLocalUser({
      username: "alice",
      displayName: "Alice Andersson",
      email: "alice@example.com",
      password: "correct horse battery staple",
    });
    const grant = await createApiKey({ name: "Eneo Integration" });
    const missingId = "00000000-0000-0000-0000-0000000000ff";

    const resolved = await resolveActors([
      { kind: "operator", ref: alice.id },
      { kind: "api-key", ref: grant.id },
      { kind: "worker", ref: null },
      { kind: "operator", ref: missingId },
    ]);

    const operator = resolved.get(actorKey("operator", alice.id));
    expect(operator?.name).toBe("Alice Andersson");
    expect(operator?.href).toBe(`/users/${alice.id}`);

    const apiKey = resolved.get(actorKey("api-key", grant.id));
    expect(apiKey?.name).toBe("Eneo Integration");
    // Grants have no page of their own — the matrix is the access overview.
    expect(apiKey?.href).toBe("/services/matrix");

    // A worker has no ref to resolve, and a deleted/unknown user resolves to no
    // name (the UI falls back to the kind label + ref).
    expect(resolved.get(actorKey("worker", null))?.name).toBeNull();
    expect(resolved.get(actorKey("operator", missingId))?.name).toBeNull();
  });
});

describe("loadCreators", () => {
  it("attributes a resource to the actor of its earliest create event", async () => {
    const alice = await createLocalUser({
      username: "alice",
      displayName: "Alice Andersson",
      password: "correct horse battery staple",
    });
    const bob = await createLocalUser({
      username: "bob",
      displayName: "Bob Berg",
      password: "correct horse battery staple",
    });
    const grant = await createApiKey({ name: "Provisioning Bot" });

    // col-1: Alice created it first; a later event by Bob must NOT override.
    await insertEvent({
      action: "admin.collection.create",
      actorKind: "operator",
      actorRef: alice.id,
      targetType: "collection",
      targetId: "col-1",
    });
    await insertEvent({
      action: "admin.collection.update",
      actorKind: "operator",
      actorRef: bob.id,
      targetType: "collection",
      targetId: "col-1",
    });
    // col-2: created by a grant (api-key actor).
    await insertEvent({
      action: "admin.collection.create",
      actorKind: "api-key",
      actorRef: grant.id,
      targetType: "collection",
      targetId: "col-2",
    });
    // col-3: only an update, never a create → no creator.
    await insertEvent({
      action: "admin.collection.update",
      actorKind: "operator",
      actorRef: alice.id,
      targetType: "collection",
      targetId: "col-3",
    });

    const creators = await loadCreators("collection", ["col-1", "col-2", "col-3"]);

    expect(creators.get("col-1")?.name).toBe("Alice Andersson");
    expect(creators.get("col-1")?.kind).toBe("operator");
    expect(creators.get("col-2")?.name).toBe("Provisioning Bot");
    expect(creators.has("col-3")).toBe(false);
  });

  it("scopes by target type and returns an empty map for no ids", async () => {
    const alice = await createLocalUser({
      username: "alice",
      displayName: "Alice Andersson",
      password: "correct horse battery staple",
    });
    await insertEvent({
      action: "admin.data_source.create",
      actorKind: "operator",
      actorRef: alice.id,
      targetType: "data_source",
      targetId: "shared-id",
    });

    // Same id, different target type → no match.
    expect((await loadCreators("collection", ["shared-id"])).has("shared-id")).toBe(false);
    expect((await loadCreators("data_source", ["shared-id"])).get("shared-id")?.name).toBe(
      "Alice Andersson",
    );
    expect((await loadCreators("data_source", [])).size).toBe(0);
  });
});
