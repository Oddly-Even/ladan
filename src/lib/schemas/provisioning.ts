/**
 * Shared schema for "provision grant G to an integration target T" — validated
 * by the command (`@/lib/commands/provisioning`) and projected to the management
 * MCP `inputSchema` via `ProvisionGrantTargetShape`.
 *
 * `target` is a discriminated union on `type`. Only the `openwebui` arm ships
 * today; the `eneo` arm (target = a space, via `PATCH /api/v1/spaces/{id}`
 * `mcp_server_ids`, optionally creating an assistant) is the documented seam —
 * adding it is a new union member + a new provisioner module + a registry case,
 * with no change to the command's authz/audit envelope.
 */
import { z } from "@/lib/openapi/zod";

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
  }),
]);

const OpenWebUiTarget = z.object({
  type: z.literal("openwebui"),
  connectionId: z.string().uuid().describe("The stored OpenWebUI connection to provision into."),
  model: OpenWebUiModelChoice,
  bindBridge: z
    .boolean()
    .optional()
    .describe("Also bind the Ladan file-upload bridge tool to the model (default false)."),
});

// ENEO SEAM (not built yet):
//   z.object({
//     type: z.literal("eneo"),
//     connectionId: z.string().uuid(),
//     space: z.discriminatedUnion("mode", [
//       z.object({ mode: z.literal("existing"), spaceId: z.string() }),
//       z.object({ mode: z.literal("create"), name: z.string() }),
//     ]),
//     createAssistant: z.boolean().optional(),
//   })

export const ProvisionGrantTargetSchema = z.object({
  apiKeyId: z.string().uuid().describe("The grant to provision (it becomes the model's bearer)."),
  target: z.discriminatedUnion("type", [OpenWebUiTarget]),
});
export const ProvisionGrantTargetShape = ProvisionGrantTargetSchema.shape;
export type ProvisionGrantTargetInput = z.infer<typeof ProvisionGrantTargetSchema>;
export type ProvisionGrantTarget = ProvisionGrantTargetInput["target"];

/** Tear down a grant's provisioning. The grant binds at most one target, so its id is enough. */
export const UnprovisionGrantTargetSchema = z.object({
  apiKeyId: z.string().uuid().describe("The provisioned grant to tear down."),
});
export const UnprovisionGrantTargetShape = UnprovisionGrantTargetSchema.shape;
export type UnprovisionGrantTargetInput = z.infer<typeof UnprovisionGrantTargetSchema>;
