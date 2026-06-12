import { z } from "@/lib/openapi/zod";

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
    .enum(["entry", "dataset", "eservice"])
    .describe(
      "What to install: a catalog feed/crawl preset (`entry`), a catalog dataset entry (`dataset`), or an Open ePlatform e-service portal (`eservice`).",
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
  // dataset-kind parameters (Kolada provider config)
  name: z.string().min(1).max(200).optional().describe("Dataset/e-service source display name."),
  municipalityCodes: z
    .array(z.string().regex(/^\d{4}$/))
    .min(1)
    .max(60)
    .optional()
    .describe("dataset kind: 4-digit municipality codes."),
  kpiGroupIds: z
    .array(z.string().min(1))
    .min(1)
    .max(20)
    .optional()
    .describe("dataset kind: Kolada KPI-group ids."),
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
      if (!input.municipalityCodes) {
        ctx.addIssue({
          code: "custom",
          path: ["municipalityCodes"],
          message: "municipalityCodes is required",
        });
      }
      if (!input.kpiGroupIds) {
        ctx.addIssue({ code: "custom", path: ["kpiGroupIds"], message: "kpiGroupIds is required" });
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
  })
  .openapi("InstallCatalogSource");
export type InstallCatalogSource = z.infer<typeof InstallCatalogSourceSchema>;
