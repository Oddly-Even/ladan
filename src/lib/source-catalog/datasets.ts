/**
 * Dataset entries of the source catalog — structured open-data APIs pulled on
 * a schedule into collection-owned tabular files (CSV), queryable through the
 * collection dataset tools (`query_dataset` & co). Each entry names a
 * `DatasetProvider` (`./providers/`) that owns the fetch; the entry itself is
 * pure catalog data.
 */
import type { DatasetCatalogEntry } from "./types";

export const DATASET_CATALOG: readonly DatasetCatalogEntry[] = [
  {
    id: "kolada-kpi",
    kind: "dataset",
    provider: "Kolada (RKA)",
    label: "Kolada – Nyckeltal för kommuner och regioner",
    description:
      "KPI:er från Kolada för valda kommuner och nyckeltalsgrupper, hämtas på schema och blir SQL-frågbara dataset i kunskapsytan.",
    sectors: ["kommun"],
    providerId: "kolada",
  },
];
