/**
 * Feature-setting commands — the transport-agnostic controller shared by the
 * /usage server action and the management MCP tools. Reading is gated on
 * `read Usage` (same gate as the /usage page); toggling a feature is a
 * `manage Usage` mutation and is audited.
 */
import { z } from "zod";
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import { db } from "@/lib/db/client";
import { featureSetting } from "@/lib/db/schema";
import { invalidateFeatureSettingCache, listFeatureSettings } from "@/lib/usage/feature-settings";
import type { FeatureSettingUpdateSchema } from "@/lib/schemas/feature-setting";
import { actorFields } from "./audit";

export async function listFeatureSettingsCommand(authz: AuthzContext) {
  authz.require("read", "Usage");
  return { features: await listFeatureSettings() };
}

export function setFeatureSettingCommand(
  authz: AuthzContext,
  input: z.infer<typeof FeatureSettingUpdateSchema>,
) {
  authz.require("manage", "Usage");
  return withAudit(
    {
      action: "admin.feature_setting.set",
      ...actorFields(authz),
      targetType: "feature_setting",
      targetId: input.feature,
      params: { ...input },
    },
    async () => {
      await db
        .insert(featureSetting)
        .values({ feature: input.feature, enabled: input.enabled })
        .onConflictDoUpdate({
          target: featureSetting.feature,
          set: { enabled: input.enabled, updatedAt: new Date() },
        });
      invalidateFeatureSettingCache();
      return { feature: input.feature, enabled: input.enabled };
    },
  );
}
