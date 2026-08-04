-- Paired knowledge endpoints renamed: `kb-<collection-slug>` -> `knowledge-<collection-slug>`
-- (prefix now matches the `knowledge` template id). Only rows that are a
-- collection's paired endpoint are touched, so an operator-picked slug that
-- happens to start with `kb-` survives. Guarded against the (dev-only) case
-- where the target slug is already taken.
UPDATE "mcp_server" AS m
SET "slug" = 'knowledge-' || substring(m."slug" FROM 4)
WHERE m."slug" LIKE 'kb-%'
  AND EXISTS (SELECT 1 FROM "collection" c WHERE c."paired_mcp_server_id" = m."id")
  AND NOT EXISTS (
    SELECT 1 FROM "mcp_server" t
    WHERE t."slug" = 'knowledge-' || substring(m."slug" FROM 4)
  );
