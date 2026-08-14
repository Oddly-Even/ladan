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
 * `api-key` — caller presented an `api_key` row's cleartext token and the
 *             key is in scope for the resolved MCP server. `actorRef` is
 *             `api_key.id`; `params.mcpServerId` carries the server.
 * `mcp-user` — oauth-mode JWT verified; `actorRef` is the `sub` claim, with
 *              `params.callerEmail` / `callerName` / `scopes` carrying the
 *              extracted identity from the token.
 * `anonymous` — caller hit an `auth_mode='none'` MCP server. No credential
 *               was presented and none was required; `actorRef` is the
 *               server id so per-server activity stays joinable.
 */
export type ActorKind = "operator" | "api-key" | "mcp-user" | "worker" | "system" | "anonymous";

export type AuditAction =
  | "mcp.tool.call"
  | "mcp.session.reconstitute"
  | "oauth.token.issue"
  | "file.upload.accept"
  | "file.workbench.authorize"
  | "file.workbench.delete"
  | "crawl.run.start"
  | "crawl.run.finish"
  | "crawl.run.cancel"
  | "crawl.run.orphan-recovered"
  | "crawl.file.indexed"
  | "file.ingest.start"
  | "file.ingest.finish"
  | "file.transcribe.start"
  | "file.transcribe.finish"
  | "admin.collection.create"
  | "admin.collection.update"
  | "admin.collection.delete"
  | "admin.service.create"
  | "admin.service.update"
  | "admin.service.archive"
  | "admin.service.unarchive"
  | "admin.service.delete"
  | "admin.service.attach_collection"
  | "admin.service.detach_collection"
  | "admin.service.set_content_default"
  | "admin.service.attach_channel"
  | "admin.service.detach_channel"
  | "admin.service.publish_channel"
  | "admin.service.save_setup"
  | "admin.service.sync_channel"
  | "admin.service.enable_channel_surface"
  | "admin.service.disable_channel_surface"
  | "admin.service.acknowledge_channel_reach"
  | "admin.service.unpublish_channel"
  | "admin.service.rotate_channel"
  | "admin.service.set_channel_rest_intake"
  | "admin.service.set_dcat"
  | "admin.service.set_runtime_policy"
  | "admin.service.clear_runtime_policy"
  | "admin.service.confirm_migration"
  | "admin.service.adopt_grant"
  | "admin.mcp_server.create"
  | "admin.mcp_server.update"
  | "admin.mcp_server.delete"
  | "admin.api_key.create"
  | "admin.api_key.duplicate"
  | "admin.api_key.update"
  | "admin.api_key.delete"
  | "admin.api_key.rotate"
  | "admin.api_key.revoke"
  | "admin.api_key.set_scope"
  | "admin.api_key.set_access_mapping"
  | "admin.api_key.add_collections"
  | "admin.api_key.set_grouping"
  | "admin.api_key.set_tags"
  | "admin.api_key.set_data_sources"
  | "admin.api_key.provision_target"
  | "admin.api_key.unprovision_target"
  | "admin.api_key.sync_provisioning"
  | "admin.user.create"
  | "admin.user.update"
  | "admin.user.set_role"
  | "admin.user.reset_password"
  | "admin.user.disable"
  | "admin.user.enable"
  | "admin.user.delete"
  | "admin.provider.create"
  | "admin.provider.update"
  | "admin.provider.delete"
  | "admin.ai_helper.generate"
  | "admin.model.create"
  | "admin.model.update"
  | "admin.model.delete"
  | "admin.model.set_default"
  | "admin.model.set_standby"
  | "admin.model.swap_provider"
  | "admin.model.migrate.start"
  | "admin.model.migrate.rollback"
  | "admin.model.migrate.cleanup"
  | "admin.model.migrate.discard"
  | "admin.data_source.create"
  | "admin.data_source.update"
  | "admin.data_source.delete"
  | "admin.data_source.pause"
  | "admin.data_source.resume"
  | "admin.data_source.retry_failed"
  | "admin.data_source.trigger_pull"
  | "data_source.dataset.pull"
  | "data_source.document.upsert"
  | "data_source.document.bulk_upsert"
  | "data_source.document.delete"
  | "data_source.document.rename"
  | "data_source.document.set_tags"
  | "data_source.document.sync_sweep"
  | "data_source.curated.import"
  | "data_source.curated.export"
  | "admin.crawl_source.create"
  | "admin.crawl_source.import"
  | "admin.crawl_source.update"
  | "admin.crawl_source.delete"
  | "admin.crawl_source.pause"
  | "admin.crawl_source.resume"
  | "admin.crawl_page.delete"
  | "admin.crawl_run.cancel"
  | "admin.index.reconcile"
  | "admin.queue.retry_failed"
  | "admin.queue.promote_job"
  | "admin.storage.cleanup_orphans"
  | "admin.pii.remask"
  | "admin.pii.backfill"
  | "admin.pii.safe_value.create"
  | "admin.pii.safe_value.delete"
  | "admin.cost_cap.upsert"
  | "admin.cost_cap.delete"
  | "admin.feature_setting.set"
  | "admin.eval_set.create"
  | "admin.eval_set.update"
  | "admin.eval_set.delete"
  | "admin.eval_question.upsert"
  | "admin.eval_question.delete"
  | "admin.eval_run.start"
  | "admin.eval_run.cancel"
  | "admin.eval_run.orphan-recovered"
  | "admin.gap_cluster.update"
  | "admin.gap_cluster.remediate"
  | "admin.tag_vocabulary.update"
  | "admin.openwebui_connection.create"
  | "admin.openwebui_connection.update"
  | "admin.openwebui_connection.delete"
  | "admin.openwebui_connection.setup"
  | "admin.openwebui_connection.unpair"
  | "admin.openwebui_connection.update_provisioning"
  | "admin.openwebui_content.update"
  | "admin.recipes.update"
  | "admin.bundle.install"
  | "admin.bundle.stage_update"
  | "admin.bundle.resolve"
  | "admin.bundle.apply_updates"
  | "admin.bundle.remove"
  | "admin.bundle.publisher.trust"
  | "admin.bundle.publisher.untrust"
  | "admin.goal_example_setting.update"
  | "admin.instance_settings.update"
  | "admin.instance_settings.logo.update"
  | "admin.instance_settings.logo.delete"
  | "admin.instance_settings.query_tracking.set"
  | "admin.instance_settings.source_type.set"
  | "admin.eneo_connection.create"
  | "admin.eneo_connection.update"
  | "admin.eneo_connection.delete"
  | "admin.eneo_connection.pair"
  | "admin.eneo_connection.unpair"
  | "admin.audit.view"
  | "admin.sessions.view";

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
  /**
   * Caller IP (trusted-proxy hop of X-Forwarded-For, see TRUSTED_PROXY_HOPS),
   * already `/24`-masked by the call site when `AUDIT_MASK_IP`. Omitted for
   * internal/worker calls. Folded into the hash chain omit-when-absent so it
   * never invalidates existing rows.
   */
  sourceIp?: string | null;
};
