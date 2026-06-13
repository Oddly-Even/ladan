/**
 * Dataset providers — the fetch half of the catalog's `dataset` entries.
 *
 * A provider turns a `data_source.config` blob into CSV files; the pull job
 * (`src/lib/data-sources/process-dataset-pull.ts`) lands them as
 * collection-owned `uploaded_file` rows via the push upsert contract
 * (`performUpload` keyed on `(dataSourceId, externalId)`), so a refresh with
 * unchanged bytes is a no-op and a changed file replaces in place. Core
 * ingest never names a concrete provider — vendor specifics stay behind this
 * interface.
 */
import { koladaProvider } from "./kolada";
import { pxwebProvider } from "./pxweb";
import { scbProvider } from "./scb";
import { socialstyrelsenProvider } from "./socialstyrelsen";

export type DatasetPullFile = {
  /** Operator-visible file name, e.g. `kolada-befolkning.csv`. */
  fileName: string;
  /** Stable upsert identity within the data source, e.g. `kolada:G2KPI1`. */
  externalId: string;
  csv: Buffer;
};

export type DatasetProvider = {
  /** Registry id, stored in `data_source.config.provider`. */
  id: string;
  /** Validate the config blob and fetch the dataset as CSV files. */
  pull(config: Record<string, unknown>): Promise<DatasetPullFile[]>;
};

const PROVIDERS: readonly DatasetProvider[] = [
  koladaProvider,
  pxwebProvider,
  scbProvider,
  socialstyrelsenProvider,
];

export function datasetProviderFor(id: string): DatasetProvider | null {
  return PROVIDERS.find((p) => p.id === id) ?? null;
}
