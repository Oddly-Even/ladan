"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { authzFromSession } from "@/lib/auth/authz";
import { canonicalizePiiValue } from "@/lib/pii/scan";
import {
  addPiiSafeValueCommand,
  AddPiiSafeValueSchema,
  addPiiSafeValuesCommand,
  AddPiiSafeValuesSchema,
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

export async function addPiiSafeValuesAction(raw: unknown) {
  const input = AddPiiSafeValuesSchema.parse(raw);
  // Pre-check each value to localize the error for the toast — the command
  // canonicalizes and validates again for the MCP surface.
  for (const v of input.values) {
    if (!canonicalizePiiValue(v.kind, v.value)) {
      const t = await getTranslations("Errors");
      throw new Error(t("invalidPiiSafeValue", { kind: v.kind }));
    }
  }
  const res = await addPiiSafeValuesCommand(await authzFromSession(), input);
  revalidatePath("/compliance/personal-data");
  return res;
}

export async function removePiiSafeValueAction(id: string) {
  const res = await removePiiSafeValueCommand(await authzFromSession(), id);
  revalidatePath("/compliance/personal-data");
  return res;
}
