ALTER TABLE "data_source" ALTER COLUMN "authority_tier" SET DEFAULT 'unverified';--> statement-breakpoint
ALTER TABLE "source_document" ALTER COLUMN "authority_tier" SET DEFAULT 'unverified';--> statement-breakpoint
ALTER TABLE "uploaded_file" ALTER COLUMN "authority_tier" SET DEFAULT 'unverified';