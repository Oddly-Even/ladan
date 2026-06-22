/**
 * The confidentiality gate — the single place every enforcement point asks "is
 * this model cleared to process this data, and if not, by how much?". Pure: no
 * DB, no I/O. Callers (collection embedding assignment, endpoint rerank/synthesis
 * config, transcription) resolve the data's sensitivity (a single level, or a
 * collection's high-water-mark via `collectionMaxSensitivity`) and the model's
 * credential locality, then render the verdict.
 *
 * Posture is warn + override: a failing verdict surfaces a warning and is
 * auditable when the operator saves anyway — it is advisory, never a hard wall.
 */
import {
  localityClearance,
  mayProcess,
  type DataLocality,
  type SensitivityLevel,
} from "@/lib/confidentiality/levels";

export type ClearanceVerdict = {
  /** True when the model's clearance covers the data's sensitivity. */
  ok: boolean;
  /** The model credential's data-locality (trust axis). */
  locality: DataLocality;
  /** The most-sensitive data the locality may process. */
  clearance: SensitivityLevel;
  /** The data's sensitivity (a single level, or a set's high-water-mark). */
  sensitivity: SensitivityLevel;
};

/** Evaluate a model (by its credential locality) against a data sensitivity. */
export function evaluateModelOverData(
  locality: DataLocality,
  sensitivity: SensitivityLevel,
): ClearanceVerdict {
  return {
    ok: mayProcess(locality, sensitivity),
    locality,
    clearance: localityClearance(locality),
    sensitivity,
  };
}
