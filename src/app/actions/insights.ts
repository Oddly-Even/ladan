"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import {
  listGapClustersCommand,
  ListGapClustersSchema,
  updateGapStatusCommand,
  UpdateGapStatusSchema,
} from "@/lib/commands/insights";

export async function listGapClustersAction(input: unknown) {
  return listGapClustersCommand(await authzFromSession(), ListGapClustersSchema.parse(input ?? {}));
}

export async function updateGapStatusAction(id: string, input: unknown) {
  const result = await updateGapStatusCommand(
    await authzFromSession(),
    id,
    UpdateGapStatusSchema.parse(input),
  );
  revalidatePath("/insights");
  return result;
}
