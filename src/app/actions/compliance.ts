"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { authzFromSession } from "@/lib/auth/authz";
import { canonicalizePiiValue } from "@/lib/pii/scan";
import {
  addPiiSafeValueCommand,
  AddPiiSafeValueSchema,
  removePiiSafeValueCommand,
} from "@/lib/commands/compliance";

export async function addPiiSafeValueAction(raw: unknown) {
  const input = AddPiiSafeValueSchema.parse(raw);
  // Pre-check here only to localize the error for the toast — the command
  // canonicalizes and validates again for the MCP surface.
  if (!canonicalizePiiValue(input.kind, input.value)) {
    const t = await getTranslations("Errors");
    throw new Error(t("invalidPiiSafeValue", { kind: input.kind }));
  }
  const res = await addPiiSafeValueCommand(await authzFromSession(), input);
  revalidatePath("/compliance/personal-data");
  return res;
}

export async function removePiiSafeValueAction(id: string) {
  const res = await removePiiSafeValueCommand(await authzFromSession(), id);
  revalidatePath("/compliance/personal-data");
  return res;
}
