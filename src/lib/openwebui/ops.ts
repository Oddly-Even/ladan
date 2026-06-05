/**
 * Op registry for the `openwebui-models` MCP integration. One entry per
 * OpenWebUI model-admin operation; a single tool kind (`openwebui_model_op`,
 * see `src/lib/mcp/tools/openwebui/`) materializes one tool per entry and the
 * builder looks the entry up by name. Mirrors the management op-registry shape,
 * but ops take an `OpenWebUiClient` (an external system) instead of an
 * `AuthzContext` — access is gated by the MCP server's own bearer auth.
 *
 * All `.describe()` / title / description text is English-only: these are
 * LLM-facing MCP tool surfaces, which the i18n rules exclude from translation.
 */
import { z } from "zod";
import type { DeepPartial, OpenWebUiClient, OpenWebUiModel } from "./client";

export type ZodShape = Record<string, z.ZodTypeAny>;

export type OpenWebUiOp<T = unknown> = {
  /** Stable registry key === default wire tool name (e.g. "list_models"). */
  name: string;
  title: string;
  /** LLM-facing description (English only). */
  description: string;
  /** Reads nothing; sets `readOnlyHint`. */
  readOnly: boolean;
  /** Requires a confirmation roundtrip (or `confirm: true`) before running. */
  requiresConfirm?: boolean;
  /** Irreversible — sets `destructiveHint`. */
  destructiveHint?: boolean;
  /** Wire input schema (LLM-facing). */
  inputSchema: ZodShape;
  /** Validate raw wire args into the typed shape `run` expects. */
  parse: (raw: unknown) => T;
  /** One-line summary shown in the confirm prompt. */
  confirmSummary?: (args: T) => string;
  /** Execute against the OpenWebUI instance. */
  run: (client: OpenWebUiClient, args: T) => Promise<unknown>;
};

function defineOp<T>(op: OpenWebUiOp<T>): OpenWebUiOp {
  return op as OpenWebUiOp;
}

const ModelIdShape = {
  model_id: z.string().min(1).describe("The OpenWebUI model id (from list_models)."),
};
const ModelIdSchema = z.object(ModelIdShape);

/** Friendly preset fields shared by update_model + create_model. */
const PresetFieldsShape = {
  name: z.string().min(1).optional().describe("Display name of the model preset."),
  base_model_id: z
    .string()
    .min(1)
    .optional()
    .describe("Underlying base model this preset is bound to (from list_base_models)."),
  system_prompt: z.string().optional().describe("System prompt applied to this model preset."),
  temperature: z.number().min(0).max(2).optional().describe("Sampling temperature (0–2)."),
  num_ctx: z.number().int().positive().optional().describe("Context window size in tokens."),
  description: z.string().optional().describe("Human-readable description shown in the workspace."),
};

/** Build the OpenWebUI patch object from the friendly preset fields. */
function presetPatch(args: {
  name?: string;
  base_model_id?: string;
  system_prompt?: string;
  temperature?: number;
  num_ctx?: number;
  description?: string;
}): DeepPartial<OpenWebUiModel> {
  const patch: DeepPartial<OpenWebUiModel> = {};
  if (args.name !== undefined) patch.name = args.name;
  if (args.base_model_id !== undefined) patch.base_model_id = args.base_model_id;
  const params: Record<string, unknown> = {};
  if (args.system_prompt !== undefined) params.system = args.system_prompt;
  if (args.temperature !== undefined) params.temperature = args.temperature;
  if (args.num_ctx !== undefined) params.num_ctx = args.num_ctx;
  if (Object.keys(params).length > 0) patch.params = params;
  if (args.description !== undefined) patch.meta = { description: args.description };
  return patch;
}

const UpdateModelShape = { ...ModelIdShape, ...PresetFieldsShape };
const UpdateModelSchema = z.object(UpdateModelShape);
type UpdateModelArgs = z.infer<typeof UpdateModelSchema>;

const CreateModelShape = {
  id: z.string().min(1).describe("Unique id for the new model preset."),
  name: z.string().min(1).describe("Display name of the model preset."),
  base_model_id: z
    .string()
    .min(1)
    .describe("Underlying base model to bind (from list_base_models)."),
  system_prompt: z.string().optional().describe("System prompt for the new preset."),
  temperature: z.number().min(0).max(2).optional().describe("Sampling temperature (0–2)."),
  num_ctx: z.number().int().positive().optional().describe("Context window size in tokens."),
  description: z.string().optional().describe("Human-readable description."),
};
const CreateModelSchema = z.object(CreateModelShape);
type CreateModelArgs = z.infer<typeof CreateModelSchema>;

export const OPENWEBUI_MODEL_OPS: OpenWebUiOp[] = [
  defineOp<Record<string, never>>({
    name: "list_models",
    title: "List OpenWebUI models",
    description:
      "List all model presets configured in the connected OpenWebUI instance. Returns each preset's id, name, and base model. Call this first to find the model_id you want to inspect or change.",
    readOnly: true,
    inputSchema: {},
    parse: () => ({}),
    run: (client) => client.listModels(),
  }),
  defineOp<Record<string, never>>({
    name: "list_base_models",
    title: "List OpenWebUI base models",
    description:
      "List the underlying base models available in the connected OpenWebUI instance. Use a returned id as base_model_id when creating or rebinding a preset.",
    readOnly: true,
    inputSchema: {},
    parse: () => ({}),
    run: (client) => client.listBaseModels(),
  }),
  defineOp<{ model_id: string }>({
    name: "get_model",
    title: "Get an OpenWebUI model",
    description:
      "Fetch the full configuration of a single OpenWebUI model preset by id — its system prompt, parameter overrides, base model binding, and metadata.",
    readOnly: true,
    inputSchema: ModelIdShape,
    parse: (raw) => ModelIdSchema.parse(raw),
    run: (client, args) => client.getModel(args.model_id),
  }),
  defineOp<UpdateModelArgs>({
    name: "update_model",
    title: "Update an OpenWebUI model",
    description:
      "Update an existing OpenWebUI model preset. Only the fields you pass are changed (the rest of the preset is preserved). Use this to set a model's system prompt, temperature, context size, display name, or base model binding.",
    readOnly: false,
    requiresConfirm: true,
    inputSchema: UpdateModelShape,
    parse: (raw) => UpdateModelSchema.parse(raw),
    confirmSummary: (a) => `Update OpenWebUI model "${a.model_id}".`,
    run: (client, args) => {
      const { model_id, ...fields } = args;
      return client.updateModel(model_id, presetPatch(fields));
    },
  }),
  defineOp<CreateModelArgs>({
    name: "create_model",
    title: "Create an OpenWebUI model",
    description:
      "Create a new OpenWebUI model preset bound to a base model, with an optional system prompt and parameter overrides.",
    readOnly: false,
    requiresConfirm: true,
    inputSchema: CreateModelShape,
    parse: (raw) => CreateModelSchema.parse(raw),
    confirmSummary: (a) => `Create OpenWebUI model "${a.id}" ("${a.name}").`,
    run: (client, args) => {
      const { id, ...fields } = args;
      return client.createModel({ id, ...presetPatch(fields) });
    },
  }),
  defineOp<{ model_id: string }>({
    name: "toggle_model",
    title: "Toggle an OpenWebUI model",
    description:
      "Toggle a model preset active/inactive in the connected OpenWebUI instance. Inactive models are hidden from the model picker.",
    readOnly: false,
    requiresConfirm: true,
    inputSchema: ModelIdShape,
    parse: (raw) => ModelIdSchema.parse(raw),
    confirmSummary: (a) => `Toggle active state of OpenWebUI model "${a.model_id}".`,
    run: (client, args) => client.toggleModel(args.model_id),
  }),
  defineOp<{ model_id: string }>({
    name: "delete_model",
    title: "Delete an OpenWebUI model",
    description: "Delete a model preset from the connected OpenWebUI instance. This is permanent.",
    readOnly: false,
    requiresConfirm: true,
    destructiveHint: true,
    inputSchema: ModelIdShape,
    parse: (raw) => ModelIdSchema.parse(raw),
    confirmSummary: (a) => `Permanently delete OpenWebUI model "${a.model_id}".`,
    run: (client, args) => client.deleteModel(args.model_id),
  }),
];

export const OPENWEBUI_MODEL_OPS_BY_NAME: Map<string, OpenWebUiOp> = new Map(
  OPENWEBUI_MODEL_OPS.map((op) => [op.name, op]),
);
