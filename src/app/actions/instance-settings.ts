"use server";

import { revalidatePath } from "next/cache";
import { getLocale } from "next-intl/server";
import { authzFromSession } from "@/lib/auth/authz";
import type { AppLocale } from "@/i18n/routing";
import {
  InstanceSettingsSchema,
  QueryTrackingUpdateSchema,
  SourceTypeSettingSchema,
} from "@/lib/schemas/instance-settings";
import {
  loadInstanceSettingsCommand,
  removeInstanceLogoCommand,
  setQueryTrackingCommand,
  setSourceTypeEnabledCommand,
  updateInstanceLogoCommand,
  updateInstanceSettingsCommand,
} from "@/lib/commands/instance-settings";

/**
 * Web adapter for the instance-settings hub (`/settings` Allmänt + Märke
 * sections). The command owns authz + audit; locale selects the language of the
 * locale-specific defaults. Both the document title and the i18n request config
 * read the row, so the root layout is revalidated on every write.
 */
export async function loadInstanceSettingsAction() {
  const locale = (await getLocale()) as AppLocale;
  return loadInstanceSettingsCommand(await authzFromSession(), locale);
}

export async function updateInstanceSettingsAction(input: unknown) {
  const parsed = InstanceSettingsSchema.parse(input);
  await updateInstanceSettingsCommand(await authzFromSession(), parsed);
  revalidatePath("/settings");
  revalidatePath("/", "layout");
}

export async function setQueryTrackingAction(input: unknown) {
  const parsed = QueryTrackingUpdateSchema.parse(input);
  await setQueryTrackingCommand(await authzFromSession(), parsed);
  revalidatePath("/settings");
  revalidatePath("/insights");
  revalidatePath("/");
}

export async function setSourceTypeEnabledAction(input: unknown) {
  const parsed = SourceTypeSettingSchema.parse(input);
  await setSourceTypeEnabledCommand(await authzFromSession(), parsed);
  revalidatePath("/settings");
  revalidatePath("/sources");
  revalidatePath("/services");
}

export async function uploadInstanceLogoAction(formData: FormData) {
  const file = formData.get("logo");
  if (!(file instanceof File)) throw new Error("No logo file provided.");
  const bytes = Buffer.from(await file.arrayBuffer());
  await updateInstanceLogoCommand(await authzFromSession(), { bytes, mime: file.type });
  revalidatePath("/settings");
  revalidatePath("/", "layout");
}

export async function removeInstanceLogoAction() {
  await removeInstanceLogoCommand(await authzFromSession());
  revalidatePath("/settings");
  revalidatePath("/", "layout");
}
