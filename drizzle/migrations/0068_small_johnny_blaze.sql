-- Add effective_date as nullable first so we can backfill existing rows, then
-- promote to NOT NULL. Fresh writes always populate it via computeEffectiveDate
-- (the freshest article/JSON-LD/Dublin Core date, else fetched_at/updated_at);
-- this backfill uses the coarse fetched_at→updated_at→created_at fallback for
-- historical rows — the precise content date refreshes on the next crawl.
ALTER TABLE "source_document" ADD COLUMN "effective_date" timestamp with time zone;--> statement-breakpoint
UPDATE "source_document" SET "effective_date" = COALESCE("fetched_at", "updated_at", "created_at");--> statement-breakpoint
ALTER TABLE "source_document" ALTER COLUMN "effective_date" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "source_document_effective_date_idx" ON "source_document" USING btree ("collection_id","effective_date");
