/**
 * Insights command layer (Phase C surface).
 *
 *   1. `listGapClustersCommand` returns clusters and honours the status filter.
 *   2. `updateGapStatusCommand` flips status and lands one
 *      `admin.gap_cluster.update` audit row.
 *   3. RBAC: a viewer may read but not update (the mutation throws AuthzError).
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, gapCluster } from "@/lib/db/schema";
import { makeAuthzContext, AuthzError, type AuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import { listGapClustersCommand, updateGapStatusCommand } from "@/lib/commands/insights";
import { closeQueueConnections } from "@/lib/queue/queues";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE gap_cluster, audit_log RESTART IDENTITY CASCADE`);
});

function ctx(role: "admin" | "viewer"): AuthzContext {
  return makeAuthzContext({
    actorKind: "operator",
    actorRef: `user-${role}`,
    ability: abilityForRole(role),
  });
}

async function seedCluster(over: { status?: "open" | "addressed" | "dismissed" } = {}) {
  const [row] = await db
    .insert(gapCluster)
    .values({
      status: over.status ?? "open",
      collectionId: null,
      embeddingModelKey: 1,
      themeLabel: "bygglov ansökan",
      suggestedAction: "Add a page on building permit applications.",
      exampleQueries: ["bygglov ansökan", "bygglov kostnad"],
      signalKinds: ["zero_hit"],
      queryCount: 4,
      centroid: [1, 0, 0, 0],
    })
    .returning({ id: gapCluster.id });
  return row!.id;
}

describe("insights commands", () => {
  it("lists clusters and filters by status", async () => {
    await seedCluster({ status: "open" });
    await seedCluster({ status: "dismissed" });

    const all = await listGapClustersCommand(ctx("admin"), {});
    expect(all).toHaveLength(2);

    const open = await listGapClustersCommand(ctx("admin"), { status: "open" });
    expect(open).toHaveLength(1);
    expect(open[0]!.status).toBe("open");
    expect(open[0]!.exampleQueries).toContain("bygglov ansökan");
  });

  it("updates status and writes exactly one audit row", async () => {
    const id = await seedCluster();
    const updated = await updateGapStatusCommand(ctx("admin"), id, { status: "addressed" });
    expect(updated.status).toBe("addressed");

    const [stored] = await db.select().from(gapCluster).where(eq(gapCluster.id, id));
    expect(stored?.status).toBe("addressed");

    const audit = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "admin.gap_cluster.update"));
    expect(audit).toHaveLength(1);
    expect(audit[0]!.targetId).toBe(id);
    expect(audit[0]!.result).toBe("ok");
    expect(audit[0]!.actorRef).toBe("user-admin");
  });

  it("lets a viewer read but not update", async () => {
    const id = await seedCluster();
    // Read is allowed.
    expect(await listGapClustersCommand(ctx("viewer"), {})).toHaveLength(1);
    // Update is denied — the authz gate throws synchronously, before the promise.
    expect(() => updateGapStatusCommand(ctx("viewer"), id, { status: "dismissed" })).toThrow(
      AuthzError,
    );
    // No audit row landed for the denied mutation.
    const audit = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "admin.gap_cluster.update"));
    expect(audit).toHaveLength(0);
  });
});
