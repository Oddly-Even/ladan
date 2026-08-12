/**
 * Instance-settings commands — the shared controller for the `/settings` web
 * actions and the management MCP ops. Backs the Allmänt + Märke sections of the
 * settings hub: the deployment identity (name, timezone, default interface
 * language) and resident-facing branding (logo, accent color, chat display name,
 * welcome greeting).
 *
 * Admin-only, gated on the `McpServer` subject (the same gate the `/settings`
 * page + the curated-content ops use). Commands take already-validated input;
 * the adapters parse with `@/lib/schemas/instance-settings`. Per the command-
 * layer rule the command owns authz + audit; locale is passed in.
 */
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import type { AppLocale } from "@/i18n/routing";
import { logger } from "@/lib/logger";
import { extForImageMime, s3Storage } from "@/lib/files/storage";
import {
  clearInstanceLogo,
  loadInstanceSettingsRow,
  setInstanceLogo,
  setManagementDcat,
  upsertInstanceSettings,
} from "@/lib/instance-settings/store";
import { resolveInstanceSettingsFromRow } from "@/lib/instance-settings/resolve";
import { getSystemMount } from "@/lib/mcp/system-mounts";
import type { DcatEndpointConfig } from "@/lib/dcat/endpoint-config";
import type { InstanceSettingsEditor } from "@/lib/instance-settings/types";
import { resolveSourceTypeSettings } from "@/lib/instance-settings/source-types";
import {
  LOGO_MAX_BYTES,
  LOGO_MIME_TYPES,
  type InstanceSettingsInput,
  type QueryTrackingUpdateInput,
  type SourceTypeSettingInput,
} from "@/lib/schemas/instance-settings";
import { invalidateQueryTrackingCache } from "@/lib/analytics/query-tracking";
import { actorFields } from "./audit";

const LOGO_OBJECT_KEY_BASE = "branding/logo";

/**
 * Read the settings for the editor. Required fields (name/timezone/locale/accent)
 * come back resolved — their fallbacks are constants, so persisting them is
 * harmless. The two text fields with a *derived* fallback (chatDisplayName falls
 * back to the instance name, welcomeMessage to a per-locale default) come back
 * RAW (empty when unset) with the resolved fallback as a separate placeholder,
 * so saving an untouched field stores null and the fallback keeps tracking.
 */
export async function loadInstanceSettingsCommand(
  authz: AuthzContext,
  locale: AppLocale,
): Promise<InstanceSettingsEditor> {
  authz.require("manage", "McpServer");
  const row = await loadInstanceSettingsRow();
  const resolved = resolveInstanceSettingsFromRow(row, locale);
  return {
    instanceName: resolved.instanceName,
    timezone: resolved.timezone,
    defaultLocale: resolved.defaultLocale,
    accentColor: resolved.accentColor,
    chatDisplayName: row.chatDisplayName ?? "",
    welcomeMessage: row.welcomeMessage ?? "",
    groundingExtraContext: row.groundingExtraContext ?? "",
    displayNamePlaceholder: resolved.chatDisplayName,
    welcomePlaceholder: resolved.welcomeMessage,
    logoUrl: resolved.logoUrl,
    queryTrackingEnabled: row.queryTrackingEnabled === true,
    sourceTypeSettings: resolveSourceTypeSettings(row.sourceTypeSettings),
  };
}

/** Upsert the scalar instance settings (the whole Allmänt + Märke field set). */
export function updateInstanceSettingsCommand(authz: AuthzContext, input: InstanceSettingsInput) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.instance_settings.update",
      ...actorFields(authz),
      targetType: "instance_settings",
      targetId: "singleton",
      params: input,
    },
    () =>
      upsertInstanceSettings({
        instanceName: input.instanceName,
        timezone: input.timezone,
        defaultLocale: input.defaultLocale,
        accentColor: input.accentColor,
        chatDisplayName: input.chatDisplayName || null,
        welcomeMessage: input.welcomeMessage || null,
        groundingExtraContext: input.groundingExtraContext || null,
      }),
  );
}

/**
 * Flip the query-tracking opt-in (`query_signal` logging). A dedicated command
 * rather than a field on the settings form: it is a one-click privacy switch
 * (Morgonbriefen's "Slå på spårning" + the settings hub) whose audit trail
 * should show the flip alone, not a whole-form save.
 */
export function setQueryTrackingCommand(authz: AuthzContext, input: QueryTrackingUpdateInput) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.instance_settings.query_tracking.set",
      ...actorFields(authz),
      targetType: "instance_settings",
      targetId: "singleton",
      params: input,
    },
    async () => {
      await upsertInstanceSettings({ queryTrackingEnabled: input.enabled });
      invalidateQueryTrackingCache();
    },
  );
}

/**
 * Flip one source type on/off (the Källor section). Per-type command like the
 * query-tracking toggle — the audit trail shows the single flip. The map is
 * merged partially so untouched types keep tracking their coded defaults.
 */
export function setSourceTypeEnabledCommand(authz: AuthzContext, input: SourceTypeSettingInput) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.instance_settings.source_type.set",
      ...actorFields(authz),
      targetType: "instance_settings",
      targetId: "singleton",
      params: input,
    },
    async () => {
      const row = await loadInstanceSettingsRow();
      await upsertInstanceSettings({
        sourceTypeSettings: {
          ...(row.sourceTypeSettings ?? {}),
          [input.sourceType]: input.enabled,
        },
      });
    },
  );
}

/** Store a new logo image and point the singleton at it. Validates type + size. */
export function updateInstanceLogoCommand(
  authz: AuthzContext,
  input: { bytes: Buffer; mime: string },
) {
  authz.require("manage", "McpServer");
  if (!(LOGO_MIME_TYPES as readonly string[]).includes(input.mime)) {
    throw new Error("Unsupported logo type — use PNG, SVG, or WebP.");
  }
  if (input.bytes.byteLength > LOGO_MAX_BYTES) {
    throw new Error("Logo is too large — keep it under 512 KB.");
  }
  const objectKey = `${LOGO_OBJECT_KEY_BASE}.${extForImageMime(input.mime)}`;
  return withAudit(
    {
      action: "admin.instance_settings.logo.update",
      ...actorFields(authz),
      targetType: "instance_settings",
      targetId: "singleton",
      params: { mime: input.mime, bytes: input.bytes.byteLength },
    },
    async () => {
      await s3Storage().put(objectKey, input.bytes, input.mime);
      await setInstanceLogo(objectKey, input.mime);
    },
  );
}

/** Clear the logo pointer and best-effort delete the stored bytes. */
export function removeInstanceLogoCommand(authz: AuthzContext) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.instance_settings.logo.delete",
      ...actorFields(authz),
      targetType: "instance_settings",
      targetId: "singleton",
    },
    async () => {
      const row = await loadInstanceSettingsRow();
      await clearInstanceLogo();
      if (row.logoObjectKey) {
        try {
          await s3Storage().delete(row.logoObjectKey);
        } catch (err) {
          // The pointer is cleared; an orphaned object is a benign cleanup miss.
          logger.warn({ err, key: row.logoObjectKey }, "instance logo delete: s3 delete failed");
        }
      }
    },
  );
}

/**
 * Set or clear the management mount's DCAT publishing config
 * (`instance_settings.management_dcat`). The mount is code-registered — there
 * is no `mcp_server` row — so its data-catalog surface is deployment
 * configuration, not an endpoint property. Services own their own DCAT via
 * `set_service_dcat`.
 */
export function setManagementDcatCommand(authz: AuthzContext, config: DcatEndpointConfig | null) {
  authz.require("manage", "McpServer");
  return withAudit(
    {
      action: "admin.instance_settings.update",
      ...actorFields(authz),
      targetType: "instance_settings",
      targetId: "singleton",
      params: { subtype: "management-dcat", enabled: config !== null },
    },
    async () => {
      await setManagementDcat(config);
      const mount = getSystemMount("management");
      return { id: mount?.surfaceId ?? "management", slug: "management", dcat: config };
    },
  );
}
