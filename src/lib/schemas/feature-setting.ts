import { z } from "@/lib/openapi/zod";

export const FeatureKeySchema = z
  .enum(["operator-assist", "insights", "groundedness", "playground"])
  .describe(
    "Optional internal AI feature: operator-assist (the ✨ helper drafts + space-setup/gap-remediation), insights (gap-mining), groundedness (answer verification), playground (MCP-testing chat).",
  );

export const FeatureSettingUpdateSchema = z.object({
  feature: FeatureKeySchema,
  enabled: z.boolean().describe("Turn the feature on (true) or off (false)."),
});

/** Raw shape for the management MCP registry (`inputSchema` derivation). */
export const FeatureSettingUpdateShape = FeatureSettingUpdateSchema.shape;
