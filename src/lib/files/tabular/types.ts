/**
 * Shared types for the tabular ingest path. The schema column itself uses
 * an inline structural type (see `uploadedFile.tabularMetadata` in
 * `src/lib/db/schema.ts`); this module re-exports the inferred shape so
 * non-schema modules don't need to import schema to construct it.
 *
 * Defined here (not in schema.ts) to keep the schema file the bottom of the
 * import graph — modules that build TabularMetadata values import from here.
 */
import type { uploadedFile } from "@/lib/db/schema";

export type TabularMetadata = NonNullable<typeof uploadedFile.$inferSelect.tabularMetadata>;
export type TabularSheet = TabularMetadata["sheets"][number];
export type TabularColumn = TabularSheet["columns"][number];
