import { z } from "@/lib/openapi/zod";
// Pure catalog data (not the index barrel — that would pull feeds/crawls in too).
import { DATASET_CATALOG } from "@/lib/source-catalog/datasets";
import { refineDatasetProviderFields } from "./data-source";

/**
 * Install one source from the curated catalog (the /open-data surface and the
 * `install_catalog_source` management op share this schema).
 *
 * Flat object rather than a discriminated union: the management registry's
 * `bodyOp` projects `inputSchema` from a flat ZodShape, so the per-kind
 * requirements are enforced in `superRefine` instead.
 *
 *   - `kind: "entry"`    — a catalog feed/crawl preset; everything but the
 *     target space comes from the entry itself.
 *   - `kind: "dataset"`  — a catalog dataset entry (e.g. Kolada); carries the
 *     provider parameters.
 *   - `kind: "eservice"` — an Open ePlatform portal picked from the
 *     municipality registry; `url`/`name` come from the picker.
 *
 * `collectionSlug` omitted ⇒ the install auto-mints (or reuses) the
 * per-provider knowledge space.
 */
export const InstallCatalogSourceShape = {
  kind: z
    .enum(["entry", "dataset", "eservice", "dataportal"])
    .describe(
      "What to install: a catalog feed/crawl preset (`entry`), a catalog dataset entry (`dataset`), an Open ePlatform e-service portal (`eservice`), or a dataset from Sveriges dataportal (`dataportal`).",
    ),
  entryId: z
    .string()
    .min(1)
    .optional()
    .describe("Catalog entry id (from list_source_catalog). Required for entry/dataset kinds."),
  collectionSlug: z
    .string()
    .min(1)
    .optional()
    .describe("Target knowledge space. Omit to auto-create (or reuse) the per-provider space."),
  runNow: z
    .boolean()
    .default(true)
    .describe("Queue the first crawl/poll immediately (entry/eservice kinds)."),
  // dataset-kind parameters (per-provider; the entry resolves which apply)
  name: z.string().min(1).max(200).optional().describe("Dataset/e-service source display name."),
  municipalityCodes: z
    .array(z.string().regex(/^\d{4}$/))
    .min(1)
    .max(60)
    .optional()
    .describe(
      "dataset kind: 4-digit municipality codes. kolada: required. scb: optional geo filter (omit for all values).",
    ),
  kpiGroupIds: z
    .array(z.string().min(1))
    .min(1)
    .max(20)
    .optional()
    .describe("dataset kind, kolada: required KPI-group ids."),
  tableIds: z
    .array(z.string().min(1).max(40))
    .min(1)
    .max(8)
    .optional()
    .describe('dataset kind, scb: required PxWeb table ids, e.g. ["TAB1267"]. One CSV per table.'),
  subject: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe('dataset kind, socialstyrelsen: required subject id (ämne), e.g. "amning".'),
  filters: z
    .record(z.string(), z.array(z.number().int()).min(1).max(500))
    .optional()
    .describe(
      "dataset kind, socialstyrelsen: optional dimension filters, dimension name → value ids. A missing dimension takes all values.",
    ),
  refreshIntervalMinutes: z
    .number()
    .int()
    .min(60)
    .max(60 * 24 * 90)
    .optional()
    .describe("dataset kind: pull cadence in minutes (default daily)."),
  // eservice-kind parameters
  url: z
    .string()
    .url()
    .optional()
    .describe("eservice kind: the Open ePlatform portal URL (from search_municipalities)."),
  // dataportal-kind parameters (the harvest URL is derived server-side)
  contextId: z
    .string()
    .regex(/^\d+$/)
    .max(20)
    .optional()
    .describe("dataportal kind: EntryStore context id of the dataset (from the browser/search)."),
  dataportalEntryId: z
    .string()
    .regex(/^\d+$/)
    .max(20)
    .optional()
    .describe("dataportal kind: EntryStore entry id of the dataset."),
  publisherName: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("dataportal kind: publisher display name — names the auto-minted knowledge space."),
};

export const InstallCatalogSourceSchema = z
  .object(InstallCatalogSourceShape)
  .superRefine((input, ctx) => {
    if ((input.kind === "entry" || input.kind === "dataset") && !input.entryId) {
      ctx.addIssue({ code: "custom", path: ["entryId"], message: "entryId is required" });
    }
    if (input.kind === "dataset") {
      if (!input.name) {
        ctx.addIssue({ code: "custom", path: ["name"], message: "name is required" });
      }
      // Per-provider field requirements, resolved from the entry. An unknown
      // entryId skips them — the install command rejects it with a clear error.
      const entry = DATASET_CATALOG.find((e) => e.id === input.entryId);
      if (entry) {
        refineDatasetProviderFields({ ...input, provider: entry.providerId }, ctx);
      }
    }
    if (input.kind === "eservice") {
      if (!input.url) {
        ctx.addIssue({ code: "custom", path: ["url"], message: "url is required" });
      }
      if (!input.name) {
        ctx.addIssue({ code: "custom", path: ["name"], message: "name is required" });
      }
    }
    if (input.kind === "dataportal") {
      for (const field of ["contextId", "dataportalEntryId", "name", "publisherName"] as const) {
        if (!input[field]) {
          ctx.addIssue({ code: "custom", path: [field], message: `${field} is required` });
        }
      }
    }
  })
  .openapi("InstallCatalogSource");
export type InstallCatalogSource = z.infer<typeof InstallCatalogSourceSchema>;
