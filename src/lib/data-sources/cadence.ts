/**
 * Dataset-source cadence presets (minutes). One list shared by the install
 * dialog, the source-row cadence menu, and any label mapping — the API
 * accepts arbitrary minutes within the schema bounds, so a non-preset value
 * maps to `null` and callers fall back to a generic label.
 */
export const DATASET_CADENCE_PRESETS = [
  { minutes: 24 * 60, key: "daily" },
  { minutes: 7 * 24 * 60, key: "weekly" },
  { minutes: 30 * 24 * 60, key: "monthly" },
] as const;

export type DatasetCadenceKey = (typeof DATASET_CADENCE_PRESETS)[number]["key"];

export function datasetCadenceKey(minutes: number | null): DatasetCadenceKey | null {
  return DATASET_CADENCE_PRESETS.find((p) => p.minutes === minutes)?.key ?? null;
}
