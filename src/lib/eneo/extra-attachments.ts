/**
 * The Eneo inverse sweep — where ELSE is the channel's MCP server attached?
 *
 * Two ways a provisioned server escapes its recorded destination, and both are
 * legitimate Eneo-admin actions Ladan only learns about by reading back:
 *
 * - the registered server (id-matched) is enabled on another space, or
 * - a NEW server entry is created pointing at the same runtime URL with the
 *   same bearer — the copy-paste case id-matching cannot see, caught by
 *   comparing `http_url` against the URLs of Ladan's own registrations, or
 * - the server is allowlisted in the personal-assistant policy (every user's
 *   personal chat) when Ladan only ever enabled it on spaces.
 *
 * The classification is a pure function so it is testable without a client;
 * the adapter hook in `service-adapter.ts` feeds it live reads. Assistants
 * inside the RECORDED space are expected reach for a space-level publication
 * and are deliberately not flagged.
 */
import type { UpstreamExtraCandidate } from "@/lib/integrations/upstream-status";
import type { EneoMcpRestriction, EneoMcpServer, EneoSpace } from "./client";
import { ENEO_PERSONAL_CHAT_REF } from "./provision-grant";

/**
 * Foreign spaces read per sweep. `GET /spaces` returns a sparse shape without
 * `mcp_servers`, so every foreign space costs its own read — past the cap the
 * result says `truncated` instead of silently claiming full coverage.
 */
export const EXTRA_SWEEP_SPACE_CAP = 25;

export function classifyExtraAttachments(input: {
  /** Server ids Ladan registered for this channel (`targetMeta.eneoServerIds`). */
  ourServerIds: string[];
  /** Every MCP server registered on the Eneo instance. */
  servers: EneoMcpServer[];
  /** The recorded reach (ladan + adopted spaces) — attachments there are expected. */
  recordedSpaceRefs: ReadonlySet<string>;
  /** Foreign spaces WITH their `mcp_servers` resolved (already capped). */
  spaces: Pick<EneoSpace, "id" | "name" | "mcp_servers">[];
  /** True when the channel's reach already records the personal chat (ladan or adopted). */
  personalChatRecorded?: boolean;
  /** The personal-assistant policy's MCP dimension, when the Eneo has one. */
  personalChatPolicy?: Pick<EneoMcpRestriction, "enabled" | "servers"> | null;
}): UpstreamExtraCandidate[] {
  const ourIds = new Set(input.ourServerIds);
  // URLs are compared exactly as Eneo stores them: a trailing-slash variant
  // reads as a distinct server, which errs toward not flagging.
  const ourUrls = new Set(
    input.servers
      .filter((server) => ourIds.has(server.id) && server.http_url)
      .map((server) => server.http_url!),
  );
  const duplicates = input.servers.filter(
    (server) => !ourIds.has(server.id) && server.http_url && ourUrls.has(server.http_url),
  );
  const flagged = new Set([...ourIds, ...duplicates.map((duplicate) => duplicate.id)]);

  const candidates: UpstreamExtraCandidate[] = duplicates.map((duplicate) => ({
    kind: "server_duplicate",
    targetRef: duplicate.id,
    name: duplicate.name ?? null,
  }));
  for (const space of input.spaces) {
    if (input.recordedSpaceRefs.has(space.id)) continue;
    if ((space.mcp_servers ?? []).some((server) => flagged.has(server.id))) {
      candidates.push({ kind: "space", targetRef: space.id, name: space.name ?? null });
    }
  }
  // The personal chat is one surface for the whole tenant: allowlisted there
  // (ours or a duplicate) while the switch is on, and not recorded, is reach
  // an Eneo admin added by hand.
  const policy = input.personalChatPolicy;
  if (
    !input.personalChatRecorded &&
    policy?.enabled &&
    policy.servers.some((server) => flagged.has(server.mcp_server_id))
  ) {
    candidates.push({ kind: "personal_chat", targetRef: ENEO_PERSONAL_CHAT_REF, name: null });
  }
  return candidates;
}
