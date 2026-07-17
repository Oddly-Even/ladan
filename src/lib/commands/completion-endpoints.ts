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
  resolveCompletionEndpointBySlug,
  updateCompletionEndpointBySlug,
} from "@/lib/completion-endpoints/store";
import { findServiceForGrant } from "@/lib/services/store";
import { ServiceCommandError } from "@/lib/services/errors";
import { actorFields } from "./audit";

/**
 * When the endpoint's grant is a service channel, the service owns the
 * endpoint's SCOPE (collections/capabilities) and its LIFECYCLE (deletion —
 * the service's unpublish removes endpoint + grant as one operation).
 * Operational configuration (model, rate limits, Turnstile, naming, enabled)
 * stays editable here with an impact notice in the UI.
 */
async function assertEndpointNotServiceChannel(slug: string): Promise<void> {
  const resolved = await resolveCompletionEndpointBySlug(slug);
  if (!resolved) return;
  const owner = await findServiceForGrant(resolved.grantId);
  if (!owner) return;
  throw new ServiceCommandError(
    "ENDPOINT_SERVICE_CHANNEL",
    { service: owner.name, slug: owner.slug },
    `this completion endpoint is a channel of service "${owner.name}" — its knowledge scope and deletion are managed from the service (slug: ${owner.slug})`,
  );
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
      params: input,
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
      params: { slug, ...input },
    },
    async () => {
      // Scope axes are the service's declaration when the endpoint is a
      // service channel; everything else on the endpoint stays editable.
      if (input.collections !== undefined || input.capabilities !== undefined) {
        await assertEndpointNotServiceChannel(slug);
      }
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
    async () => {
      await assertEndpointNotServiceChannel(slug);
      return deleteCompletionEndpointBySlug(slug);
    },
  );
}
