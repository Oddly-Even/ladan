/**
 * Server-minted workspace handles — the cross-call scope for session files
 * (file-workbench, audio, tabular), per the MCP 2026-07-28 / SEP-2567
 * pattern: the server returns an explicit handle in tool results and accepts
 * it back as an ordinary `workspace_id` tool argument. This is what keeps
 * uploaded-file state working across turns for hosts that open a fresh MCP
 * protocol session per completion.
 *
 * Resolution order for a tool call:
 *   1. An explicit `workspace_id` argument — validated and binding-checked
 *      (surface, then end-user principal, then grant). A handle alone never
 *      grants access.
 *   2. The caller's forwarded end-user identity — most recent unexpired
 *      workspace for `(surface, principal)`. Covers hosts whose history
 *      truncation dropped the handle from context.
 *   3. The transport session — workspace minted under this `Mcp-Session-Id`.
 *      Implicit continuity for stable-session clients; removed with the
 *      session machinery when the stateless core lands.
 *   4. Mint (state-creating tools) or no workspace (read tools ⇒ host-scoped
 *      files only).
 *
 * TTL: refreshed on every use. A workspace outliving its files is harmless;
 * files carry their own `expires_at` and the cleanup job reaps both.
 */
import { and, desc, eq, gt } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { workspace } from "@/lib/db/schema";
import type { ToolContext } from "@/lib/mcp/templates/types";
import { FileWorkbenchAuthError } from "./authorize";

/**
 * The `workspace_id` input every session-file tool accepts. Deliberately
 * instructive: hosts replay tool args/results into later turns' context, so
 * the description is what teaches the model to re-pass the handle.
 */
export const WorkspaceIdInputSchema = z
  .string()
  .optional()
  .describe(
    "Workspace handle ('ws_…') returned by previous file tool calls. " +
      "Always pass it when you have one — it keeps uploaded files and " +
      "transcripts reachable across turns and new connections.",
  );

/** Handle shape: `ws_` + UUID. Anchored, case-normalized at parse time. */
const WORKSPACE_ID_RE = /^ws_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Workspace idle TTL — matches the session-file default file TTL (24 h). */
const WORKSPACE_TTL_MS = 24 * 60 * 60 * 1000;

export function isWorkspaceId(raw: string): boolean {
  return WORKSPACE_ID_RE.test(raw);
}

/** The caller identity a workspace binds to, derived from the tool context. */
export function principalKeyFromContext(ctx: ToolContext): string | null {
  return ctx.caller ? `${ctx.caller.issuer}#${ctx.caller.sub}` : null;
}

export type ResolveWorkspaceInput = {
  /** The `workspace_id` tool argument, when the model passed one. */
  requested?: string | undefined;
  /** Transport session id (`RequestHandlerExtra.sessionId`), when present. */
  sessionId?: string | undefined;
  ctx: ToolContext;
  /**
   * State-creating tools mint a workspace when none resolves; read tools
   * pass false and get `null` (⇒ only host-scoped files are visible).
   */
  create: boolean;
};

/**
 * Resolve the workspace for a tool call. Returns the workspace id, or null
 * when nothing resolves and `create` is false. Throws
 * `FileWorkbenchAuthError` on a handle that is malformed, unknown, expired,
 * from another surface, or bound to someone else.
 */
export async function resolveWorkspace(input: ResolveWorkspaceInput): Promise<string | null> {
  const { ctx } = input;
  const principalKey = principalKeyFromContext(ctx);
  const apiKeyId = ctx.apiKeyId ?? null;
  const now = new Date();

  if (input.requested !== undefined && input.requested !== "") {
    if (!isWorkspaceId(input.requested)) {
      throw new FileWorkbenchAuthError(
        `workspace_id must be the 'ws_…' handle returned by a previous tool call (got: '${input.requested.slice(0, 60)}')`,
      );
    }
    const id = input.requested.toLowerCase();
    const [row] = await db
      .select()
      .from(workspace)
      .where(and(eq(workspace.id, id), gt(workspace.expiresAt, now)))
      .limit(1);
    // One scope-opaque error for unknown/expired/foreign handles — the
    // handle is not an oracle for what exists elsewhere.
    const denied = () =>
      new FileWorkbenchAuthError(
        "unknown, expired, or foreign workspace_id — a workspace belongs to the endpoint and caller " +
          "that created it. Omit workspace_id to start a fresh workspace.",
      );
    if (!row || row.mcpServerId !== ctx.mcpServerId) throw denied();
    // Identity binding: an identity-bound workspace requires the same
    // identity. A grant binding applies when no identity is involved.
    if (row.principalKey !== null) {
      if (principalKey === null || row.principalKey !== principalKey) throw denied();
    } else if (row.apiKeyId !== null && apiKeyId !== null && row.apiKeyId !== apiKeyId) {
      throw denied();
    }
    await touchWorkspace(id, now);
    return id;
  }

  if (principalKey !== null) {
    const [row] = await db
      .select({ id: workspace.id })
      .from(workspace)
      .where(
        and(
          eq(workspace.mcpServerId, ctx.mcpServerId),
          eq(workspace.principalKey, principalKey),
          gt(workspace.expiresAt, now),
        ),
      )
      .orderBy(desc(workspace.lastUsedAt))
      .limit(1);
    if (row) {
      await touchWorkspace(row.id, now);
      return row.id;
    }
  }

  if (input.sessionId) {
    const [row] = await db
      .select({ id: workspace.id })
      .from(workspace)
      .where(
        and(
          eq(workspace.mcpServerId, ctx.mcpServerId),
          eq(workspace.originMcpSessionId, input.sessionId),
          gt(workspace.expiresAt, now),
        ),
      )
      .orderBy(desc(workspace.lastUsedAt))
      .limit(1);
    if (row) {
      await touchWorkspace(row.id, now);
      return row.id;
    }
  }

  if (!input.create) return null;

  const id = `ws_${crypto.randomUUID()}`;
  await db.insert(workspace).values({
    id,
    mcpServerId: ctx.mcpServerId,
    apiKeyId,
    principalKey,
    originMcpSessionId: input.sessionId ?? null,
    expiresAt: new Date(now.getTime() + WORKSPACE_TTL_MS),
  });
  return id;
}

/**
 * Per-tool-call convenience over `resolveWorkspace`: honors the surface's
 * `skip_session_check` mode (⇒ host-scoped only, no workspace), collapses
 * `null` to `undefined` for the downstream scope filters.
 */
export async function resolveWorkspaceForCall(opts: {
  requested: string | undefined;
  extra: { sessionId?: string } | undefined;
  ctx: ToolContext;
  skipSessionCheck: boolean | undefined;
  /** State-creating tools mint when nothing resolves; read tools omit. */
  create?: boolean;
}): Promise<string | undefined> {
  if (opts.skipSessionCheck) return undefined;
  return (
    (await resolveWorkspace({
      requested: opts.requested,
      sessionId: opts.extra?.sessionId,
      ctx: opts.ctx,
      create: opts.create ?? false,
    })) ?? undefined
  );
}

async function touchWorkspace(id: string, now: Date): Promise<void> {
  await db
    .update(workspace)
    .set({ lastUsedAt: now, expiresAt: new Date(now.getTime() + WORKSPACE_TTL_MS) })
    .where(eq(workspace.id, id));
}
