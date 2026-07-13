/**
 * The query-tracking opt-in (Morgonbriefen läge 03's "Slå på spårning").
 *
 *  1. Default is OFF and fail-closed: with no instance_settings row,
 *     `recordQuerySignal` writes nothing.
 *  2. `setQueryTrackingCommand` flips the switch for real: the next record
 *     call persists a row, and the flip itself is audited.
 *  3. Turning it off again takes effect immediately in-process (the command
 *     invalidates the TTL cache).
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, querySignal } from "@/lib/db/schema";
import { recordQuerySignal } from "@/lib/analytics/query-signal";
import {
  invalidateQueryTrackingCache,
  isQueryTrackingEnabled,
} from "@/lib/analytics/query-tracking";
import { setQueryTrackingCommand } from "@/lib/commands/instance-settings";
import { makeAuthzContext, type AuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import { closeQueueConnections } from "@/lib/queue/queues";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE query_signal, instance_settings, audit_log RESTART IDENTITY CASCADE`,
  );
  invalidateQueryTrackingCache();
});

function adminCtx(): AuthzContext {
  return makeAuthzContext({
    actorKind: "operator",
    actorRef: "user-admin",
    ability: abilityForRole("admin"),
  });
}

function signal(query: string) {
  return {
    toolKind: "search_knowledge" as const,
    toolName: "search_knowledge",
    query,
    hitCount: 1,
    topScore: 0.9,
    result: "ok" as const,
  };
}

describe("query tracking opt-in", () => {
  it("defaults to off — recordQuerySignal writes nothing", async () => {
    expect(await isQueryTrackingEnabled()).toBe(false);
    await recordQuerySignal(signal("bygglov altan"));
    expect(await db.select().from(querySignal)).toHaveLength(0);
  });

  it("the command enables recording and audits the flip", async () => {
    await setQueryTrackingCommand(adminCtx(), { enabled: true });

    expect(await isQueryTrackingEnabled()).toBe(true);
    await recordQuerySignal(signal("öppettider bibliotek"));
    const rows = await db.select().from(querySignal);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.queryText).toBe("öppettider bibliotek");

    const audits = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "admin.instance_settings.query_tracking.set"));
    expect(audits).toHaveLength(1);
    expect(audits[0]!.params).toMatchObject({ enabled: true });
  });

  it("turning it off gates the very next call (cache invalidated)", async () => {
    await setQueryTrackingCommand(adminCtx(), { enabled: true });
    await recordQuerySignal(signal("first"));

    await setQueryTrackingCommand(adminCtx(), { enabled: false });
    await recordQuerySignal(signal("second"));

    const rows = await db.select().from(querySignal);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.queryText).toBe("first");
  });
});
