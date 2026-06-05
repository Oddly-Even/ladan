/**
 * Completion-endpoint commands — the shared controller for the web actions
 * (`src/app/actions/completion-endpoints.ts`) and the management MCP tools
 * (`src/lib/mcp/tools/management/registry.ts`). Commands take already-validated
 * input and an `AuthzContext`, so both view layers enforce the same
 * `manage CompletionEndpoint` gate + audit-actor attribution.
 */
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import type {
  CompletionEndpointCreate,
  CompletionEndpointUpdate,
} from "@/lib/schemas/completion-endpoint";
import {
  createCompletionEndpoint,
  deleteCompletionEndpointBySlug,
  listCompletionEndpoints,
  loadCompletionEndpointBySlug,
  updateCompletionEndpointBySlug,
} from "@/lib/completion-endpoints/store";
import { actorFields } from "./audit";

/** Drop the plaintext Turnstile secret before it reaches the audit log. */
function redactParams<T extends { turnstileSecret?: string | null }>(input: T): T {
  if (input.turnstileSecret == null) return input;
  return { ...input, turnstileSecret: "[redacted]" };
}

export function listCompletionEndpointsCommand(authz: AuthzContext) {
  authz.require("manage", "CompletionEndpoint");
  return listCompletionEndpoints();
}

export function loadCompletionEndpointCommand(authz: AuthzContext, slug: string) {
  authz.require("manage", "CompletionEndpoint");
  return loadCompletionEndpointBySlug(slug);
}

export function createCompletionEndpointCommand(
  authz: AuthzContext,
  input: CompletionEndpointCreate,
) {
  authz.require("manage", "CompletionEndpoint");
  return withAudit(
    {
      action: "admin.completion_endpoint.create",
      ...actorFields(authz),
      targetType: "completion_endpoint",
      resolveTargetId: (e) => e.id,
      params: redactParams(input),
    },
    () => createCompletionEndpoint(input),
  );
}

export function updateCompletionEndpointCommand(
  authz: AuthzContext,
  slug: string,
  input: CompletionEndpointUpdate,
) {
  authz.require("manage", "CompletionEndpoint");
  return withAudit(
    {
      action: "admin.completion_endpoint.update",
      ...actorFields(authz),
      targetType: "completion_endpoint",
      resolveTargetId: (e) => e.id,
      params: { slug, ...redactParams(input) },
    },
    async () => {
      const updated = await updateCompletionEndpointBySlug(slug, input);
      if (!updated) throw new Error(`completion_endpoint ${slug} not found`);
      return updated;
    },
  );
}

export function deleteCompletionEndpointCommand(authz: AuthzContext, slug: string) {
  authz.require("manage", "CompletionEndpoint");
  return withAudit(
    {
      action: "admin.completion_endpoint.delete",
      ...actorFields(authz),
      targetType: "completion_endpoint",
      resolveTargetId: (r) => r.id,
      params: { slug },
    },
    () => deleteCompletionEndpointBySlug(slug),
  );
}
