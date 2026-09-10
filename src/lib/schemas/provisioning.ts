/**
 * Shared schema for "provision grant G to an integration target T" — validated
 * by the command (`@/lib/commands/provisioning`) and projected to the management
 * MCP `inputSchema` via `ProvisionGrantTargetShape`.
 *
 * `target` is a discriminated union on `type`. The `openwebui` arm binds a grant
 * to a model preset; the `eneo` arm enables the grant's tools on an Eneo surface
 * (a space, optionally with an assistant, or every user's personal chat). Each arm is a union member + a
 * provisioner module (`@/lib/openwebui/provision-grant`, `@/lib/eneo/provision-grant`)
 * routed from the command, with one shared authz/audit envelope.
 */
import { z } from "@/lib/openapi/zod";

/**
 * Who in OpenWebUI may use a newly created model preset — maps to the preset's
 * `access_control`. `public` (the default) leaves it open to every user;
 * `groups` restricts read/use to the given OpenWebUI group ids. Only honoured on
 * the `create` branch — existing presets keep their operator-configured access.
 */
const OpenWebUiModelAccess = z.discriminatedUnion("visibility", [
  z.object({ visibility: z.literal("public") }),
  z.object({
    visibility: z.literal("groups"),
    groupIds: z
      .array(z.string().min(1))
      .min(1)
      .describe("OpenWebUI group ids allowed to use the model (from list_provisionable_groups)."),
  }),
]);

/** Target an existing OpenWebUI model preset, or create a new one to bind to. */
const OpenWebUiModelChoice = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("existing"),
    modelId: z.string().min(1).max(200).describe("Id of an existing OpenWebUI model preset."),
  }),
  z.object({
    mode: z.literal("create"),
    id: z.string().min(1).max(200).describe("Id for the new model preset (slug-like)."),
    name: z.string().min(1).max(200).describe("Display name for the new model preset."),
    baseModelId: z.string().min(1).max(200).describe("Base model the new preset runs on."),
    systemPrompt: z
      .string()
      .max(8000)
      .optional()
      .describe("Optional system prompt for the preset."),
    access: OpenWebUiModelAccess.optional().describe(
      "Who may use the new preset in OpenWebUI (default: public/all users).",
    ),
  }),
]);

export const OpenWebUiTargetSchema = z.object({
  type: z.literal("openwebui"),
  connectionId: z.string().uuid().describe("The stored OpenWebUI connection to provision into."),
  model: OpenWebUiModelChoice,
  bindBridge: z
    .boolean()
    .optional()
    .describe("Also bind the Ladan file-upload bridge tool to the model (default false)."),
});

/** Target an existing Eneo space, or create a new one (create needs a user-owned Eneo key). */
const EneoSpaceChoice = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("existing"),
    spaceId: z.string().uuid().describe("Id of an existing Eneo space to enable the tools on."),
  }),
  z.object({
    mode: z.literal("create"),
    name: z.string().min(1).max(200).describe("Name for the new Eneo space."),
  }),
]);

/** Optionally also wire an assistant (the chat surface) — omit for space-level only. */
const EneoAssistantChoice = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("existing"),
    assistantId: z.string().uuid().describe("Id of an existing assistant in the space."),
  }),
  z.object({
    mode: z.literal("create"),
    name: z
      .string()
      .min(1)
      .max(200)
      .describe("Name for the new assistant (create needs a user key)."),
  }),
]);

/**
 * Where in Eneo the channel's tools are enabled. Eneo registers a server
 * once at the tenant root and enables it per surface:
 *  - `space`: a shared space (and optionally one assistant in it) — reach is
 *    that space's membership.
 *  - `personal_chat`: every user's personal assistant, through Eneo's
 *    tenant-wide governance policy. Reach is every user with personal chat.
 *    Ladan only adds its own server to the policy's allowlist; it never
 *    switches the tenant's "allow tools in the personal assistant" policy on.
 */
const EneoSurfaceChoice = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("space"),
    space: EneoSpaceChoice,
    assistant: EneoAssistantChoice.optional().describe(
      "Assistant to enable the grant's tools on. Omit to only enable them at the space level.",
    ),
  }),
  z.object({
    kind: z.literal("personal_chat"),
    enabledByDefault: z
      .boolean()
      .default(true)
      .describe(
        "Whether the server starts switched ON in each user's personal chat (users can still toggle it per conversation).",
      ),
  }),
]);
export type EneoSurface = z.infer<typeof EneoSurfaceChoice>;

export const EneoTargetSchema = z.object({
  type: z.literal("eneo"),
  connectionId: z.string().uuid().describe("The stored Eneo connection to provision into."),
  surface: EneoSurfaceChoice,
  perUserSso: z
    .boolean()
    .optional()
    .describe(
      "Broker per-user SSO tokens (ID-JAG) instead of installing a static bearer. The channel's runtime URL becomes the OAuth audience, and each Eneo user's own identity narrows the channel's ceiling via its ABAC bindings. Omit for a shared bearer.",
    ),
});

export const ProvisionGrantTargetSchema = z.object({
  apiKeyId: z
    .string()
    .uuid()
    .describe("The grant to provision (it becomes the integration's bearer to Ladan)."),
  target: z.discriminatedUnion("type", [OpenWebUiTargetSchema, EneoTargetSchema]),
});
export const ProvisionTargetSchema = ProvisionGrantTargetSchema.shape.target;
export const ProvisionGrantTargetShape = ProvisionGrantTargetSchema.shape;
export type ProvisionGrantTargetInput = z.infer<typeof ProvisionGrantTargetSchema>;
export type ProvisionGrantTarget = ProvisionGrantTargetInput["target"];

/** Input for `list_provisionable_assistants` — assistants inside one Eneo space. */
export const ListProvisionableAssistantsSchema = z.object({
  connectionId: z.string().uuid().describe("The stored Eneo connection."),
  spaceId: z.string().uuid().describe("The Eneo space to list assistants from."),
});
export const ListProvisionableAssistantsShape = ListProvisionableAssistantsSchema.shape;
export type ListProvisionableAssistantsInput = z.infer<typeof ListProvisionableAssistantsSchema>;

/** Tear down a grant's provisioning. The grant binds at most one target, so its id is enough. */
export const UnprovisionGrantTargetSchema = z.object({
  apiKeyId: z.string().uuid().describe("The provisioned grant to tear down."),
});
export const UnprovisionGrantTargetShape = UnprovisionGrantTargetSchema.shape;
export type UnprovisionGrantTargetInput = z.infer<typeof UnprovisionGrantTargetSchema>;
