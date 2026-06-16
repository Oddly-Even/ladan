/**
 * Shared contract for the per-provider parameter sections of the catalog
 * install dialog. Each component owns its option fetching + selection state
 * and reports `{ complete, payload }` upward; the dialog stays generic
 * (name, cadence, target space) and spreads the payload into the install
 * action input. Components unmount when the dialog closes, so selection
 * state resets for free.
 */
export type DatasetParamsPayload = {
  municipalityCodes?: string[];
  kpiGroupIds?: string[];
  tableIds?: string[];
  subject?: string;
  filters?: Record<string, number[]>;
};

export type DatasetParamsState = {
  /** True when every provider-required field is filled in. */
  complete: boolean;
  payload: DatasetParamsPayload;
};

export type DatasetParamsProps = {
  /** Mirrors the dialog's open state — gates the option fetch. */
  open: boolean;
  onChange: (state: DatasetParamsState) => void;
  /**
   * Pre-seed the selection for the edit flow — the source's current params.
   * Absent for fresh installs (the component starts empty). Seeded once, after
   * the provider's options/dimensions are available to resolve labels.
   */
  initial?: DatasetParamsPayload;
};
