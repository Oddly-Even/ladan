/**
 * Op registry for the `openwebui-models` MCP integration. One entry per
 * OpenWebUI admin operation (models, prompts, assistant, banner); a single tool
 * kind (`openwebui_op`,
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
import { DEFAULT_ASSISTANT_MODEL_ID, LADAN_BANNER_ID } from "./defaults";
import { resolveOpenWebUiContent } from "./content";
import { recipesForOpenWebUi } from "./recipe-projection";
import { resolveOrgContext } from "./defaults";
import { loadRecipeOverrides } from "@/lib/recipes/store";
import { resolveStoredRecipes } from "@/lib/recipes/resolve";
import { findPromptIdByCommand, removePromptsByCommand, upsertPrompts } from "./prompts";
import { provisionAssistant } from "./assistant";
import { clearKnowledgeBanner, setKnowledgeBanner } from "./banner";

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

const MODEL_OPS: OpenWebUiOp[] = [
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

// --- Prompts: slash-command recipes (OpenWebUI Prompts) ---

/** Normalize to a single leading slash so commands reconcile by a stable key. */
function normalizeCommand(raw: string): string {
  return `/${raw.trim().replace(/^\/+/, "")}`;
}

const CommandShape = {
  command: z
    .string()
    .min(1)
    .describe("The slash-command, e.g. '/overview' (a leading slash is added if omitted)."),
};
const CommandSchema = z.object(CommandShape);

const CreatePromptShape = {
  ...CommandShape,
  title: z.string().min(1).describe("Display title shown in the OpenWebUI prompt picker."),
  content: z
    .string()
    .min(1)
    .describe("The prompt body inserted into the chat (supports {{vars}})."),
};
const CreatePromptSchema = z.object(CreatePromptShape);
type CreatePromptArgs = z.infer<typeof CreatePromptSchema>;

const UpdatePromptShape = {
  ...CommandShape,
  title: z.string().min(1).optional().describe("New display title (unchanged if omitted)."),
  content: z.string().min(1).optional().describe("New prompt body (unchanged if omitted)."),
};
const UpdatePromptSchema = z.object(UpdatePromptShape);
type UpdatePromptArgs = z.infer<typeof UpdatePromptSchema>;

const PROMPT_OPS: OpenWebUiOp[] = [
  defineOp<Record<string, never>>({
    name: "list_prompts",
    title: "List OpenWebUI prompts",
    description:
      "List the slash-command prompts configured in the connected OpenWebUI instance. Returns each prompt's command, title, and content.",
    readOnly: true,
    inputSchema: {},
    parse: () => ({}),
    run: (client) => client.listPrompts(),
  }),
  defineOp<CreatePromptArgs>({
    name: "create_prompt",
    title: "Create an OpenWebUI prompt",
    description:
      "Create a slash-command prompt in the connected OpenWebUI instance, visible to all users. Use this to add a reusable chat recipe.",
    readOnly: false,
    requiresConfirm: true,
    inputSchema: CreatePromptShape,
    parse: (raw) => CreatePromptSchema.parse(raw),
    confirmSummary: (a) => `Create OpenWebUI prompt "${normalizeCommand(a.command)}".`,
    run: (client, args) =>
      client.createPrompt({
        command: normalizeCommand(args.command),
        title: args.title,
        content: args.content,
      }),
  }),
  defineOp<UpdatePromptArgs>({
    name: "update_prompt",
    title: "Update an OpenWebUI prompt",
    description:
      "Update the title and/or content of an existing slash-command prompt (found by its command). Fields you omit are left unchanged.",
    readOnly: false,
    requiresConfirm: true,
    inputSchema: UpdatePromptShape,
    parse: (raw) => UpdatePromptSchema.parse(raw),
    confirmSummary: (a) => `Update OpenWebUI prompt "${normalizeCommand(a.command)}".`,
    run: async (client, args) => {
      const command = normalizeCommand(args.command);
      const id = await findPromptIdByCommand(client, command);
      if (!id) throw new Error(`No OpenWebUI prompt with command "${command}".`);
      const current = await client.getPrompt(id);
      const title =
        args.title ??
        (typeof current?.name === "string"
          ? current.name
          : typeof current?.title === "string"
            ? current.title
            : command);
      const content = args.content ?? (typeof current?.content === "string" ? current.content : "");
      return client.updatePrompt(id, { command, title, content });
    },
  }),
  defineOp<{ command: string }>({
    name: "delete_prompt",
    title: "Delete an OpenWebUI prompt",
    description:
      "Delete a slash-command prompt from the connected OpenWebUI instance (found by its command). This is permanent.",
    readOnly: false,
    requiresConfirm: true,
    destructiveHint: true,
    inputSchema: CommandShape,
    parse: (raw) => CommandSchema.parse(raw),
    confirmSummary: (a) => `Permanently delete OpenWebUI prompt "${normalizeCommand(a.command)}".`,
    run: async (client, args) => {
      const command = normalizeCommand(args.command);
      await removePromptsByCommand(client, [command]);
      return { deleted: command };
    },
  }),
  defineOp<Record<string, never>>({
    name: "provision_knowledge_prompts",
    title: "Install Ladan knowledge prompts",
    description:
      "Install Ladan's curated knowledge slash-commands (overview, deep research, fact-check, e-services, news) into the connected OpenWebUI instance so users can drive the knowledge tools without knowing their names. Uses the deployment's content config. Idempotent: re-running updates the existing prompts.",
    readOnly: false,
    requiresConfirm: true,
    inputSchema: {},
    parse: () => ({}),
    confirmSummary: () => "Install Ladan's curated knowledge slash-commands into OpenWebUI.",
    run: async (client) => {
      // Connection-wide manual install: gate by the tool kinds the deployment's
      // api_key servers expose (the pairing flow gates more precisely, by the
      // pairing's own callback key). Same neutral recipe catalog as the MCP side.
      // effective-tools is imported lazily to avoid a module cycle
      // (ops → effective-tools → tool-registry → materialize → ops).
      const { allApiKeyServerToolKinds } = await import("@/lib/mcp/effective-tools");
      const [{ language }, overrides, toolKinds] = await Promise.all([
        resolveOrgContext(),
        loadRecipeOverrides(),
        allApiKeyServerToolKinds(),
      ]);
      const recipes = recipesForOpenWebUi(language, overrides, toolKinds);
      const commands = await upsertPrompts(client, recipes);
      return { installed: commands };
    },
  }),
  defineOp<Record<string, never>>({
    name: "remove_knowledge_prompts",
    title: "Remove Ladan knowledge prompts",
    description:
      "Remove Ladan's curated knowledge slash-commands from the connected OpenWebUI instance.",
    readOnly: false,
    requiresConfirm: true,
    destructiveHint: true,
    inputSchema: {},
    parse: () => ({}),
    confirmSummary: () => "Remove Ladan's curated knowledge slash-commands from OpenWebUI.",
    run: async (client) => {
      // Remove every recipe command (ungated) so teardown is complete regardless
      // of which tools are currently exposed.
      const [{ language }, overrides] = await Promise.all([
        resolveOrgContext(),
        loadRecipeOverrides(),
      ]);
      const commands = resolveStoredRecipes(language, overrides).map((r) => r.command);
      await removePromptsByCommand(client, commands);
      return { removed: commands };
    },
  }),
];

// --- Assistant: turnkey "Knowledge Assistant" preset + starter chips ---

const SetSuggestionPromptsShape = {
  ...ModelIdShape,
  prompts: z
    .array(z.string().min(1))
    .max(20)
    .describe("Starter prompt chips shown on the model's empty chat screen."),
};
const SetSuggestionPromptsSchema = z.object(SetSuggestionPromptsShape);
type SetSuggestionPromptsArgs = z.infer<typeof SetSuggestionPromptsSchema>;

const ProvisionAssistantShape = {
  base_model_id: z
    .string()
    .min(1)
    .describe("Underlying base model to bind the assistant to (from list_base_models)."),
  model_id: z
    .string()
    .min(1)
    .optional()
    .describe(`Id for the assistant preset (defaults to "${DEFAULT_ASSISTANT_MODEL_ID}").`),
  name: z.string().min(1).optional().describe("Display name (defaults to the content config)."),
};
const ProvisionAssistantSchema = z.object(ProvisionAssistantShape);
type ProvisionAssistantArgs = z.infer<typeof ProvisionAssistantSchema>;

const ASSISTANT_OPS: OpenWebUiOp[] = [
  defineOp<SetSuggestionPromptsArgs>({
    name: "set_suggestion_prompts",
    title: "Set OpenWebUI starter prompts",
    description:
      "Set the starter prompt chips shown on a model's empty chat screen. Replaces the existing chips.",
    readOnly: false,
    requiresConfirm: true,
    inputSchema: SetSuggestionPromptsShape,
    parse: (raw) => SetSuggestionPromptsSchema.parse(raw),
    confirmSummary: (a) => `Set ${a.prompts.length} starter prompt(s) on model "${a.model_id}".`,
    run: (client, args) =>
      client.updateModel(args.model_id, {
        meta: { suggestion_prompts: args.prompts.map((content) => ({ content })) },
      }),
  }),
  defineOp<ProvisionAssistantArgs>({
    name: "provision_knowledge_assistant",
    title: "Create the Ladan Knowledge Assistant",
    description:
      "Create (or update) a turnkey 'Knowledge Assistant' model preset bound to a base model: a tool-savvy system prompt, starter chips, and the Ladan file bridge + tool servers bound to it. Idempotent on the model id.",
    readOnly: false,
    requiresConfirm: true,
    inputSchema: ProvisionAssistantShape,
    parse: (raw) => ProvisionAssistantSchema.parse(raw),
    confirmSummary: (a) =>
      `Create/update the Knowledge Assistant "${a.model_id ?? DEFAULT_ASSISTANT_MODEL_ID}" on base model "${a.base_model_id}".`,
    run: async (client, args) => {
      const content = await resolveOpenWebUiContent();
      const modelId = await provisionAssistant(client, {
        modelId: args.model_id ?? DEFAULT_ASSISTANT_MODEL_ID,
        baseModelId: args.base_model_id,
        name: args.name ?? content.assistantName,
        systemPrompt: content.assistantSystemPrompt,
        suggestionPrompts: content.suggestionPrompts,
      });
      return { model_id: modelId };
    },
  }),
];

// --- Banner: admin announcement banner ---

const SetBannerShape = {
  content: z
    .string()
    .min(1)
    .optional()
    .describe("Banner text (Markdown). Defaults to the deployment content config."),
  type: z
    .enum(["info", "warning", "error", "success"])
    .optional()
    .describe("Banner style (defaults to the content config)."),
  dismissible: z
    .boolean()
    .optional()
    .describe("Whether users can dismiss the banner (default true)."),
};
const SetBannerSchema = z.object(SetBannerShape);
type SetBannerArgs = z.infer<typeof SetBannerSchema>;

const BANNER_OPS: OpenWebUiOp[] = [
  defineOp<Record<string, never>>({
    name: "get_banner",
    title: "List OpenWebUI banners",
    description:
      "List the admin announcement banners configured in the connected OpenWebUI instance.",
    readOnly: true,
    inputSchema: {},
    parse: () => ({}),
    run: (client) => client.getBanners(),
  }),
  defineOp<SetBannerArgs>({
    name: "set_knowledge_banner",
    title: "Set the knowledge-base banner",
    description:
      "Set (or replace) Ladan's announcement banner in the connected OpenWebUI instance. Leaves any other banners untouched.",
    readOnly: false,
    requiresConfirm: true,
    inputSchema: SetBannerShape,
    parse: (raw) => SetBannerSchema.parse(raw),
    confirmSummary: () => "Set Ladan's knowledge-base banner in OpenWebUI.",
    run: async (client, args) => {
      const effective = await resolveOpenWebUiContent();
      const banners = await setKnowledgeBanner(client, {
        id: LADAN_BANNER_ID,
        content: args.content ?? effective.bannerContent,
        type: args.type ?? effective.bannerType,
        dismissible: args.dismissible,
      });
      return { banners };
    },
  }),
  defineOp<Record<string, never>>({
    name: "clear_knowledge_banner",
    title: "Clear the knowledge-base banner",
    description:
      "Remove Ladan's announcement banner from the connected OpenWebUI instance. Leaves any other banners in place.",
    readOnly: false,
    requiresConfirm: true,
    destructiveHint: true,
    inputSchema: {},
    parse: () => ({}),
    confirmSummary: () => "Remove Ladan's knowledge-base banner from OpenWebUI.",
    run: async (client) => {
      const banners = await clearKnowledgeBanner(client, LADAN_BANNER_ID);
      return { banners };
    },
  }),
];

export const OPENWEBUI_OPS: OpenWebUiOp[] = [
  ...MODEL_OPS,
  ...PROMPT_OPS,
  ...ASSISTANT_OPS,
  ...BANNER_OPS,
];

export const OPENWEBUI_OPS_BY_NAME: Map<string, OpenWebUiOp> = new Map(
  OPENWEBUI_OPS.map((op) => [op.name, op]),
);
