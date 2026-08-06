/**
 * One-time repoint of published service channels onto their runtime endpoints.
 *
 * Before the pivot an integration was wired to the CONFIGURED endpoints a
 * service's collections happened to resolve to (`/mcp/{slug}`). Those endpoints
 * are retired; each channel now serves its own derived endpoint at
 * `/mcp/runtime/{channelRef}`. Provisioning already installs the new URL, so
 * repointing is just a sync per managed channel.
 *
 * Run once after upgrading:
 *
 *   docker exec ladan-dev bash -lc "cd /workspace && bun run scripts/repoint-channels-to-runtime.ts"
 *
 * Idempotent: a channel whose downstream already carries the runtime URL syncs
 * to the same state. `direct_mcp` channels need no call at all — their operator
 * copies the new URL from the service page, and the bearer is unchanged.
 *
 * Source: docs/runtime-endpoint.md.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { service, serviceChannel } from "@/lib/db/schema";
import { makeAuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import { syncServiceChannelCommand } from "@/lib/commands/services";
import { runtimeEndpointFor } from "@/lib/runtime/urls";
import { closeQueueConnections } from "@/lib/queue/queues";

async function main(): Promise<void> {
  const rows = await db
    .select({
      apiKeyId: serviceChannel.apiKeyId,
      label: serviceChannel.label,
      mode: serviceChannel.mode,
      channelRef: serviceChannel.channelRef,
      serviceSlug: service.slug,
    })
    .from(serviceChannel)
    .innerJoin(service, eq(service.id, serviceChannel.serviceId));

  const managed = rows.filter((r) => r.mode === "managed_integration");
  const direct = rows.filter((r) => r.mode !== "managed_integration");

  console.log(`${rows.length} channel(s): ${managed.length} managed, ${direct.length} direct.`);

  // A script has no session; act as an operator with the same authority the
  // service page's sync button runs under.
  const authz = makeAuthzContext({
    ability: abilityForRole("admin"),
    actorKind: "system",
    actorRef: "repoint-channels-to-runtime",
  });

  let ok = 0;
  for (const row of managed) {
    try {
      await syncServiceChannelCommand(authz, row.serviceSlug, row.apiKeyId);
      ok += 1;
      console.log(
        `  synced  ${row.serviceSlug} · ${row.label} → ${runtimeEndpointFor(row.channelRef)}`,
      );
    } catch (err) {
      // Keep going: one unreachable integration must not block the rest.
      console.error(
        `  FAILED  ${row.serviceSlug} · ${row.label}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  if (direct.length > 0) {
    console.log("\nDirect-MCP channels need a manual re-point (same bearer, new URL):");
    for (const row of direct) {
      console.log(`  ${row.serviceSlug} · ${row.label} → ${runtimeEndpointFor(row.channelRef)}`);
    }
  }

  console.log(`\n${ok}/${managed.length} managed channel(s) repointed.`);
}

await main();
await closeQueueConnections();
process.exit(0);
