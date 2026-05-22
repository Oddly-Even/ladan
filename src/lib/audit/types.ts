/**
 * Audit log vocabulary — central source of truth.
 *
 * `action` values follow `domain.subject.verb` ("mcp.tool.call",
 * "admin.collection.create", "file.workbench.authorize"). Adding a new
 * action requires adding it to `AuditAction` here and using it at the
 * call site — no DB migration. The plain-text column keeps the DB
 * agnostic; this union keeps callers honest.
 */

/**
 * `mcp-bearer` — static argon2 bearer matched a server row; no caller identity.
 * `mcp-user`   — oauth-mode JWT verified; `actorRef` is the `sub` claim, with
 *                `params.callerEmail` / `callerName` / `scopes` carrying the
 *                extracted identity from the token.
 */
export type ActorKind = "operator" | "mcp-bearer" | "mcp-user" | "worker" | "system";

export type AuditAction =
  | "mcp.tool.call"
  | "mcp.session.reconstitute"
  | "file.upload.accept"
  | "file.workbench.authorize"
  | "file.workbench.delete"
  | "crawl.run.start"
  | "crawl.run.finish"
  | "file.ingest.start"
  | "file.ingest.finish"
  | "admin.collection.create"
  | "admin.collection.update"
  | "admin.collection.delete"
  | "admin.mcp_server.create"
  | "admin.mcp_server.update"
  | "admin.mcp_server.delete"
  | "admin.mcp_server.rotate_bearer"
  | "admin.provider.create"
  | "admin.provider.update"
  | "admin.provider.delete"
  | "admin.model.create"
  | "admin.model.update"
  | "admin.model.delete"
  | "admin.model.set_default"
  | "admin.crawl_source.create"
  | "admin.crawl_source.update"
  | "admin.crawl_source.delete";

export type AuditResult = "ok" | "error";

export type AuditInput = {
  action: AuditAction;
  actorKind: ActorKind;
  actorRef?: string | null;
  sessionRef?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  toolName?: string | null;
  /**
   * Free-form structured input. Will be passed through the redaction
   * layer before storage — callers must NOT pre-redact (so the redactor
   * sees everything and the rules stay centralized).
   */
  params: unknown;
  result: AuditResult;
  errorMessage?: string | null;
  latencyMs?: number | null;
};
