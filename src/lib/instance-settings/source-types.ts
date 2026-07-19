/**
 * Instance-wide source-type policy — which source kinds an operator may CREATE.
 * Resolved by merging the `instance_settings` map over the coded defaults
 * (push OFF out of the box). Enforced at the command layer so the web UI and
 * the management MCP surface obey the same switch, and mirrored in the UI by
 * hiding disabled cards in the source-type pickers. Existing sources of a
 * disabled type keep running — only creation is gated.
 */
import { DEFAULT_SOURCE_TYPE_SETTINGS } from "./defaults";
import { loadInstanceSettingsRow } from "./store";
import {
  TOGGLEABLE_SOURCE_TYPES,
  type SourceTypeSettings,
  type ToggleableSourceType,
} from "./types";

export function resolveSourceTypeSettings(
  stored: Partial<SourceTypeSettings> | null,
): SourceTypeSettings {
  return { ...DEFAULT_SOURCE_TYPE_SETTINGS, ...(stored ?? {}) };
}

/** The effective enable map (row merged over the coded defaults). */
export async function loadSourceTypeSettings(): Promise<SourceTypeSettings> {
  const row = await loadInstanceSettingsRow();
  return resolveSourceTypeSettings(row.sourceTypeSettings);
}

/** The disabled types, for page loaders feeding the pickers' `excludeTypes`. */
export async function listDisabledSourceTypes(): Promise<ToggleableSourceType[]> {
  const settings = await loadSourceTypeSettings();
  return TOGGLEABLE_SOURCE_TYPES.filter((type) => !settings[type]);
}

/** Command-layer gate for source creation. */
export async function assertSourceTypeEnabled(type: ToggleableSourceType): Promise<void> {
  const settings = await loadSourceTypeSettings();
  if (!settings[type]) {
    throw new Error(
      `Source type "${type}" is disabled on this instance — an administrator can enable it under Settings → Sources.`,
    );
  }
}
