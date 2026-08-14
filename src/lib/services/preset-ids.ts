/**
 * Preset identifiers, split from `presets.ts` so the Zod schema can enumerate
 * them without pulling the capability-group table into the schema module's
 * import graph (`presets.ts` imports the schema for `ServiceInputChoice`).
 */
export const SERVICE_PRESET_IDS = ["fileAnalysis", "audioTranscription", "openData"] as const;
export type ServicePresetId = (typeof SERVICE_PRESET_IDS)[number];
