/**
 * Dev utility: wipe Ladan/test artifacts from every stored OpenWebUI connection
 * so pairing can be exercised from a clean slate.
 *
 * For each connection it unpairs (revokes the callback key + clears Ladan's
 * pairing state, best-effort OpenWebUI teardown) and then sweeps the OpenWebUI
 * side directly: tool servers → empty, all tools deleted, banners → empty, all
 * prompts deleted, and the Ladan assistant model preset removed. Foreign /
 * non-Ladan model presets are left intact (they aren't pairing config).
 *
 * DESTRUCTIVE — and only intended for local development. Dry-run by default;
 * pass `--yes` to actually apply:
 *
 *   docker exec ladan-dev bash -lc "cd /workspace && bun run owui:clean"          # preview
 *   docker exec ladan-dev bash -lc "cd /workspace && bun run owui:clean --yes"    # apply
 */
import { listConnections, loadConnectionSecret } from "@/lib/openwebui/connection";
import { createOpenWebUiClient } from "@/lib/openwebui/client";
import { unpairConnection } from "@/lib/openwebui/pairing";

// Legacy id of the retired connection-wide "Knowledge Assistant" preset. Ladan no
// longer creates it (per-grant provisioning replaced it), but we still sweep any
// stale copy left in a dev OpenWebUI from before the change.
const LEGACY_ASSISTANT_MODEL_ID = "ladan-knowledge-assistant";

const apply = process.argv.includes("--yes");
const tag = apply ? "" : "[dry-run] ";

const connections = await listConnections();
if (connections.length === 0) {
  console.log("No stored OpenWebUI connections. Nothing to do.");
  process.exit(0);
}
if (!apply) {
  console.log("DRY RUN — pass --yes to apply. Would clean these connections:\n");
}

for (const c of connections) {
  console.log(`=== ${c.label} (${c.baseUrl}) ===`);
  const secret = await loadConnectionSecret(c.id);
  if (!secret) {
    console.log("  (no secret — skipped)\n");
    continue;
  }
  const client = createOpenWebUiClient(secret);

  // Read current state for a transparent report (works in dry-run too).
  const [servers, tools, banners, prompts] = await Promise.all([
    client.getToolServers().catch(() => []),
    client.listTools().catch(() => []),
    client.getBanners().catch(() => []),
    client.listPrompts().catch(() => []),
  ]);
  console.log(`  ${tag}tool servers: ${servers.length} → 0`);
  console.log(`  ${tag}tools: ${tools.map((t) => t.id).join(", ") || "none"} → deleted`);
  console.log(`  ${tag}banners: ${banners.length} → 0`);
  console.log(`  ${tag}prompts: ${prompts.map((p) => p.command).join(", ") || "none"} → deleted`);
  console.log(
    `  ${tag}legacy assistant preset: ${LEGACY_ASSISTANT_MODEL_ID} → deleted (if present)`,
  );

  if (!apply) {
    console.log("");
    continue;
  }

  // Apply. Each step best-effort so one failure doesn't strand the rest.
  await unpairConnection(c.id).catch((e) =>
    console.log(`  unpair skipped: ${e instanceof Error ? e.message.slice(0, 80) : e}`),
  );
  await client.setToolServers([]).catch(() => {});
  for (const t of tools) await client.deleteTool(t.id).catch(() => {});
  await client.setBanners([]).catch(() => {});
  for (const p of prompts)
    if (typeof p.id === "string") await client.deletePrompt(p.id).catch(() => {});
  await client.deleteModel(LEGACY_ASSISTANT_MODEL_ID).catch(() => {});
  console.log("  ✓ cleaned\n");
}

console.log(apply ? "Clean slate ready. Re-pair from Ladan ▸ Integrations ▸ OpenWebUI." : "");
process.exit(0);
