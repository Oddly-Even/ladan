/**
 * openwebui-models template — model-admin tools for an external OpenWebUI
 * instance. Materializes one focused tool per entry in the OpenWebUI op
 * registry (`src/lib/openwebui/ops.ts`), each calling OpenWebUI's
 * `/api/v1/models/...` admin API so a chat LLM can list, inspect, and
 * (re)configure workspace model presets — system prompt, parameter overrides,
 * base-model binding — mid-conversation.
 *
 * This is an opt-in integration: it's `hidden` from the generic template
 * gallery and provisioned from the dedicated OpenWebUI admin surface, which
 * supplies the `connection_id` of a stored `openwebui_connection` (base URL +
 * encrypted admin token). The connection is loaded + decrypted at tool-call
 * time; only its id lives in the server's parameter values.
 *
 * Mutating ops (update/create/delete/toggle) confirm before running —
 * interactive elicitation when the client supports it, else an explicit
 * `confirm: true` arg (the path used over OpenWebUI's stateless OpenAPI tool
 * server). See `src/lib/mcp/tools/openwebui/build.ts`.
 */
import { defineMcpTemplate } from "@/lib/mcp/templates";
import { OPENWEBUI_OP_KIND } from "@/lib/mcp/tools/openwebui/types";
import { OPENWEBUI_OPS } from "@/lib/openwebui/ops";

export default defineMcpTemplate({
  id: "openwebui-models",
  name: "OpenWebUI admin",
  description:
    "Configure an external OpenWebUI instance from chat: workspace model presets (system prompt, parameters, base model), slash-command prompts, a turnkey knowledge assistant, and announcement banners. Calls OpenWebUI's admin API; provisioned from the OpenWebUI integration settings.",
  tags: [{ key: "template:openwebui-models", label: "OpenWebUI admin", kind: "system" }],
  hidden: true,
  parameters: {
    connection_id: {
      type: "string",
      label: "OpenWebUI connection",
      description:
        "Id of the stored OpenWebUI connection (base URL + admin token) these tools call. Managed in the OpenWebUI integration settings.",
      required: true,
      // Auto-wired when the server is created from the OpenWebUI integration page;
      // a raw connection UUID is not something an operator should hand-edit.
      hidden: true,
    },
  },
  setup: { kind: "parameter_form" },
  discoveryConfig: { enabled: true, pinned: ["list_models"] },
  materialize(params) {
    const connectionId = String(params.connection_id ?? "");
    return OPENWEBUI_OPS.map((op) => ({
      kind: OPENWEBUI_OP_KIND,
      op: op.name,
      name: op.name,
      title: op.title,
      description: op.description,
      connectionId,
    }));
  },
});
