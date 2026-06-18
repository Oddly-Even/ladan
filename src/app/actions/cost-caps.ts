"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import { deleteCostCapCommand, upsertCostCapCommand } from "@/lib/commands/cost-caps";
import { CostCapDeleteSchema, CostCapUpsertSchema } from "@/lib/schemas/cost-cap";

export async function upsertCostCapAction(raw: unknown) {
  const input = CostCapUpsertSchema.parse(raw);
  const res = await upsertCostCapCommand(await authzFromSession(), input);
  revalidatePath("/costs");
  revalidatePath("/usage");
  revalidatePath("/");
  return res;
}

export async function deleteCostCapAction(raw: unknown) {
  const input = CostCapDeleteSchema.parse(raw);
  const res = await deleteCostCapCommand(await authzFromSession(), input);
  revalidatePath("/costs");
  revalidatePath("/usage");
  revalidatePath("/");
  return res;
}
