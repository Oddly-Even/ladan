/**
 * Shared `limit`/`offset` input fields for offset-paginated list commands.
 * The `.describe()` texts are what code-mode `search_docs` renders, so they
 * spell out the paging contract — without them a model guesses cursor-style
 * fields (`cursor`/`nextCursor`) that don't exist.
 */
import { z } from "zod";

export const PageShape = {
  limit: z.number().int().min(1).max(200).optional().describe("Page size (default 50, max 200)."),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      "Rows to skip (default 0). To page through everything, repeat with offset += limit until offset + items.length reaches the returned total.",
    ),
};
