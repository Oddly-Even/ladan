import { z } from "zod";

/**
 * Selector for bulk file deletion. Either an explicit id list ("delete these")
 * or "all in the collection except a few" (the select-all-across-pages mode).
 * Mirrors `BulkDeleteSelector` in `@/lib/files/uploaded-files`.
 */
export const BulkDeleteFilesSelectorSchema = z.union([
  z.object({ ids: z.array(z.string().uuid()).min(1) }),
  z.object({ all: z.literal(true), exceptIds: z.array(z.string().uuid()) }),
]);

export type BulkDeleteFilesSelector = z.infer<typeof BulkDeleteFilesSelectorSchema>;
