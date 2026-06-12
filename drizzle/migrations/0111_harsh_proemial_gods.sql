DROP INDEX "data_source_collection_slug_uq";--> statement-breakpoint
-- Backfill the bridged web sources that predate slug-at-create: derive the
-- base from the URL hostname (scheme + path stripped; non-URL names pass
-- through), slugify, and dedupe within the collection — against existing
-- slugs and the other backfilled rows — with a numeric suffix.
WITH candidates AS (
  SELECT
    id,
    collection_id,
    created_at,
    left(
      coalesce(
        nullif(
          trim(both '-' from regexp_replace(
            lower(split_part(regexp_replace(name, '^[a-z][a-z0-9+.-]*://', '', 'i'), '/', 1)),
            '[^a-z0-9]+', '-', 'g'
          )),
          ''
        ),
        'source'
      ),
      80
    ) AS base
  FROM data_source
  WHERE slug IS NULL
),
numbered AS (
  SELECT
    c.id,
    c.base,
    row_number() OVER (PARTITION BY c.collection_id, c.base ORDER BY c.created_at, c.id)
      + CASE WHEN EXISTS (
          SELECT 1 FROM data_source d2
          WHERE d2.collection_id = c.collection_id AND d2.slug = c.base
        ) THEN 1 ELSE 0 END AS seq
  FROM candidates c
)
UPDATE data_source d
SET slug = n.base || CASE WHEN n.seq > 1 THEN '-' || n.seq ELSE '' END
FROM numbered n
WHERE d.id = n.id;--> statement-breakpoint
ALTER TABLE "data_source" ALTER COLUMN "slug" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "data_source_collection_slug_uq" ON "data_source" USING btree ("collection_id","slug");
