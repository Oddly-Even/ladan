/**
 * Tool description overrides — the per-tool operator override shape carried
 * by `descriptionOverrideFor` in the runtime tool build. (The endpoint-row
 * schemas that used to live here died with the configured-endpoint
 * generation.)
 */
import { z } from "@/lib/openapi/zod";

export const McpToolOverrideSchema = z
  .object({
    description: z.string().max(1000).optional(),
    source: z.enum(["generated", "manual"]).optional(),
    generatedAt: z.iso.datetime().optional(),
    modelId: z.uuid().optional(),
  })
  .openapi("McpToolOverride");

export const McpToolOverridesSchema = z
  .record(
    z
      .string()
      .min(1)
      .max(120)
      .regex(/^[a-z0-9_]+$/, "lowercase letters, digits, underscores"),
    McpToolOverrideSchema,
  )
  .default({})
  .openapi("McpToolOverrides");

export type McpToolOverride = z.infer<typeof McpToolOverrideSchema>;
export type McpToolOverrides = z.infer<typeof McpToolOverridesSchema>;
