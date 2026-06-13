/**
 * Flat input → stored provider config blob. The create/install wire schemas
 * are flat (the management registry projects MCP `inputSchema` from a flat
 * ZodShape), so this is the single place that picks exactly the fields the
 * provider owns and re-validates them through the provider's own config
 * schema — junk or cross-provider fields never reach `data_source.config`.
 */
import type { DatasetProviderId } from "@/lib/source-catalog/types";
import { KoladaConfigSchema } from "./kolada";
import { PxWebConfigSchema } from "./pxweb";
import { ScbConfigSchema } from "./scb";
import { SocialstyrelsenConfigSchema } from "./socialstyrelsen";

export type DatasetProviderFields = {
  catalogEntryId?: string;
  municipalityCodes?: string[];
  kpiGroupIds?: string[];
  tableIds?: string[];
  tableUrls?: string[];
  selections?: Record<string, string[]>;
  subject?: string;
  filters?: Record<string, number[]>;
  refreshIntervalMinutes?: number;
  /** Storage format, cross-provider. Appended to the stored blob, not parsed by
   *  the provider schemas (the pull job reads it directly). */
  storeAs?: "csv" | "parquet";
};

/**
 * Audit-friendly summary of the provider parameters: small arrays verbatim,
 * the (potentially hundreds-of-ids) filters record as counts per dimension.
 */
export function datasetParamsSummary(input: DatasetProviderFields): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (input.municipalityCodes) out.municipalityCodes = input.municipalityCodes;
  if (input.kpiGroupIds) out.kpiGroupIds = input.kpiGroupIds;
  if (input.tableIds) out.tableIds = input.tableIds;
  if (input.tableUrls) out.tableUrls = input.tableUrls;
  if (input.selections) {
    out.selectionCounts = Object.fromEntries(
      Object.entries(input.selections).map(([dim, codes]) => [dim, codes.length]),
    );
  }
  if (input.subject) out.subject = input.subject;
  if (input.filters) {
    out.filterCounts = Object.fromEntries(
      Object.entries(input.filters).map(([dim, ids]) => [dim, ids.length]),
    );
  }
  if (input.storeAs) out.storeAs = input.storeAs;
  return out;
}

export function buildDatasetProviderConfig(
  providerId: DatasetProviderId,
  input: DatasetProviderFields,
): Record<string, unknown> {
  const base = {
    provider: providerId,
    catalogEntryId: input.catalogEntryId,
    refreshIntervalMinutes: input.refreshIntervalMinutes ?? 24 * 60,
  };
  // The provider schemas strip unknown keys, so the cross-provider `storeAs` is
  // appended AFTER the per-provider parse rather than threaded through each one.
  const parsed = ((): Record<string, unknown> => {
    switch (providerId) {
      case "kolada":
        return KoladaConfigSchema.parse({
          ...base,
          municipalityCodes: input.municipalityCodes,
          kpiGroupIds: input.kpiGroupIds,
        });
      case "pxweb":
        return PxWebConfigSchema.parse({
          ...base,
          tableUrls: input.tableUrls,
          selections: input.selections,
        });
      case "scb":
        return ScbConfigSchema.parse({
          ...base,
          tableIds: input.tableIds,
          municipalityCodes: input.municipalityCodes,
        });
      case "socialstyrelsen":
        return SocialstyrelsenConfigSchema.parse({
          ...base,
          subject: input.subject,
          filters: input.filters,
        });
    }
  })();
  return input.storeAs ? { ...parsed, storeAs: input.storeAs } : parsed;
}
