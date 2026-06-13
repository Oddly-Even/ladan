"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import { setFeatureSettingCommand } from "@/lib/commands/feature-settings";
import { FeatureSettingUpdateSchema } from "@/lib/schemas/feature-setting";

export async function setFeatureSettingAction(raw: unknown) {
  const input = FeatureSettingUpdateSchema.parse(raw);
  const res = await setFeatureSettingCommand(await authzFromSession(), input);
  revalidatePath("/usage");
  revalidatePath("/");
  return res;
}
