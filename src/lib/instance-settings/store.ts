/**
 * Persistence for the `instance_settings` singleton. Mirrors
 * `goal-settings/store.ts`: a best-effort read (an unmigrated DB or a read
 * error resolves to "no row" ⇒ coded defaults, so the document title / chat
 * branding never break on a content-read failure) plus partial upserts. A small
 * module cache is invalidated on write — the row is read in the root layout
 * (title) and the i18n request config (timezone) on every render.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema";
import type { InstanceSettingsRow } from "./types";

const SINGLETON_ID = "singleton";

const EMPTY_ROW: InstanceSettingsRow = {
  instanceName: null,
  timezone: null,
  defaultLocale: null,
  accentColor: null,
  chatDisplayName: null,
  welcomeMessage: null,
  logoObjectKey: null,
  logoMime: null,
  queryTrackingEnabled: null,
  sourceTypeSettings: null,
};

let cache: { value: InstanceSettingsRow } | null = null;

/** Drop the cached row — call after a write so the next read reflects it. */
export function invalidateInstanceSettingsCache(): void {
  cache = null;
}

/** The stored row, or the all-null fallback when none is set. Best-effort + cached. */
export async function loadInstanceSettingsRow(): Promise<InstanceSettingsRow> {
  if (cache) return cache.value;
  let value: InstanceSettingsRow = EMPTY_ROW;
  try {
    const [row] = await db
      .select({
        instanceName: instanceSettings.instanceName,
        timezone: instanceSettings.timezone,
        defaultLocale: instanceSettings.defaultLocale,
        accentColor: instanceSettings.accentColor,
        chatDisplayName: instanceSettings.chatDisplayName,
        welcomeMessage: instanceSettings.welcomeMessage,
        logoObjectKey: instanceSettings.logoObjectKey,
        logoMime: instanceSettings.logoMime,
        queryTrackingEnabled: instanceSettings.queryTrackingEnabled,
        sourceTypeSettings: instanceSettings.sourceTypeSettings,
      })
      .from(instanceSettings)
      .where(eq(instanceSettings.id, SINGLETON_ID))
      .limit(1);
    if (row) value = row;
  } catch {
    value = EMPTY_ROW;
  }
  cache = { value };
  return value;
}

/** Upsert the named columns on the singleton (the un-passed columns are left as-is). */
export async function upsertInstanceSettings(patch: Partial<InstanceSettingsRow>): Promise<void> {
  await db
    .insert(instanceSettings)
    .values({ id: SINGLETON_ID, ...patch, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: instanceSettings.id,
      set: { ...patch, updatedAt: new Date() },
    });
  invalidateInstanceSettingsCache();
}

/** Point the singleton at a stored logo object. */
export async function setInstanceLogo(objectKey: string, mime: string): Promise<void> {
  await upsertInstanceSettings({ logoObjectKey: objectKey, logoMime: mime });
}

/** Clear the logo pointer (the bytes are best-effort deleted by the command). */
export async function clearInstanceLogo(): Promise<void> {
  await upsertInstanceSettings({ logoObjectKey: null, logoMime: null });
}
