/**
 * Dev utility: wipe Ladan/test artifacts from every stored Eneo connection so
 * pairing can be exercised from a clean slate.
 *
 * For each connection it tears down the pairing — deletes the registered Eneo
 * MCP servers, revokes the callback key, clears Ladan's pairing state — and then
 * sweeps the Eneo side directly: any MCP server still registered by Ladan
 * (matched by the "by Ladan" description tag pairing stamps on) is deleted.
 * Foreign / non-Ladan MCP servers are left intact.
 *
 * Unlike `unpairConnection`, which deletes the remote servers *before* clearing
 * the local row, this runs every remote call under a timeout so an unreachable
 * Eneo can never block the local clear — the whole point of a "clean slate".
 *
 * DESTRUCTIVE — and only intended for local development. Dry-run by default;
 * pass `--yes` to actually apply:
 *
 *   docker exec ladan-dev bash -lc "cd /workspace && bun run eneo:clean"          # preview
 *   docker exec ladan-dev bash -lc "cd /workspace && bun run eneo:clean --yes"    # apply
 */
import { listConnections, loadConnectionSecret, clearPairingState } from "@/lib/eneo/connection";
import { createEneoClient, type EneoMcpServer } from "@/lib/eneo/client";
import { revokeApiKey } from "@/lib/auth/api-keys";
import { LADAN_BRAND } from "@/lib/eneo/naming";

const apply = process.argv.includes("--yes");
const tag = apply ? "" : "[dry-run] ";

/** Cap every remote Eneo call: the client uses a plain `fetch` with no timeout,
 *  and a stalled instance must not hang the local teardown. */
const REMOTE_TIMEOUT_MS = 8000;
function withTimeout<T>(p: Promise<T>, fallback: T): Promise<T> {
  return Promise.race([
    p.catch(() => fallback),
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), REMOTE_TIMEOUT_MS)),
  ]);
}

/** True for MCP servers pairing registered (description carries the Ladan tag). */
function isLadanRegistered(s: EneoMcpServer): boolean {
  const description = typeof s.description === "string" ? s.description : "";
  return description.toLowerCase().includes(`by ${LADAN_BRAND.toLowerCase()}`);
}

const connections = await listConnections();
if (connections.length === 0) {
  console.log("No stored Eneo connections. Nothing to do.");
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
  const client = createEneoClient(secret);

  // Read current state for a transparent report (works in dry-run too).
  const servers = await withTimeout(client.listMcpServers(), [] as EneoMcpServer[]);
  const ladanServers = servers.filter(isLadanRegistered);
  console.log(`  ${tag}paired: ${c.eneoConfig != null ? "yes" : "no"}`);
  console.log(`  ${tag}callback key: ${c.callbackApiKeyId ? "revoke" : "none"}`);
  console.log(
    `  ${tag}Ladan MCP servers: ${ladanServers.map((s) => s.name ?? s.id).join(", ") || "none"} → deleted`,
  );
  console.log(`  ${tag}foreign MCP servers: ${servers.length - ladanServers.length} → kept`);

  if (!apply) {
    console.log("");
    continue;
  }

  // Best-effort, time-bounded remote teardown: the servers this pairing
  // recorded, plus any Ladan-registered server the list surfaced (orphans from a
  // failed pair). Deduped by id so a recorded server isn't deleted twice.
  const remoteIds = new Set([
    ...(c.eneoConfig?.exposed ?? []).map((e) => e.eneoMcpServerId),
    ...ladanServers.map((s) => s.id),
  ]);
  for (const id of remoteIds) await withTimeout(client.deleteMcpServer(id), undefined);

  // Local clear — always runs, even when the remote was unreachable above.
  if (c.callbackApiKeyId) await revokeApiKey(c.callbackApiKeyId);
  await clearPairingState(c.id);
  console.log("  ✓ cleaned\n");
}

console.log(apply ? "Clean slate ready. Re-pair from Ladan ▸ Integrations ▸ Eneo." : "");
process.exit(0);
