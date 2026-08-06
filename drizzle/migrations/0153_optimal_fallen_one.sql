ALTER TABLE "api_key" ADD COLUMN "collections_unrestricted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Backfill: before this column, zero `api_key_collection` rows meant
-- "unrestricted". Preserve that for every existing grant. From here on a grant
-- with zero rows and `collections_unrestricted = false` is an explicit EMPTY
-- ceiling (a service published with no durable knowledge).
UPDATE "api_key" SET "collections_unrestricted" = true
WHERE NOT EXISTS (
  SELECT 1 FROM "api_key_collection" WHERE "api_key_collection"."api_key_id" = "api_key"."id"
);
