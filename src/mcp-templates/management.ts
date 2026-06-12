/**
 * management template — the operator control plane over MCP. Materializes one
 * focused tool per entry in the management registry
 * (`src/lib/mcp/tools/management/registry.ts`), each backed by the same command
 * the web UI calls. Admin-only: every tool builds an `AuthzContext` from the
 * caller and denies when there is none, so this template must only ever be
 * attached to an `api_key`-auth server (or driven from the operator playground).
 *
 * Discovery is on (`search_tools` / `load_tools`) because the surface is large;
 * two orientation tools stay pinned so a fresh session isn't empty.
 */
import { defineMcpTemplate } from "@/lib/mcp/templates";
import { MANAGEMENT_OPS } from "@/lib/mcp/tools/management/registry";
import { managementFilesProvider } from "@/lib/dcat/files/management-files";

export default defineMcpTemplate({
  id: "management",
  name: "Management",
  description:
    "Operator control plane: manage collections, sources, MCP servers, API keys, providers/models, users, evaluations, and uploaded files over MCP. Mirrors the admin UI; admin-only.",
  tags: [{ key: "template:management", label: "Management", kind: "system" }],
  parameters: {},
  setup: { kind: "parameter_form" },
  discoveryConfig: { enabled: true, pinned: ["list_collections", "list_mcp_servers"] },
  files: managementFilesProvider,
  materialize() {
    return MANAGEMENT_OPS.map((op) => ({
      kind: "management_op" as const,
      op: op.name,
      name: op.name,
      // No explicit title: the builder resolves the deployment-locale default
      // (management-titles.ts), falling back to the registry's English title.
      description: op.description,
    }));
  },
});
