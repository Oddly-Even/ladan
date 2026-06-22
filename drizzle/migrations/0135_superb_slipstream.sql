ALTER TABLE "data_source" ALTER COLUMN "authority_tier" SET DEFAULT 'draft';--> statement-breakpoint
ALTER TABLE "source_document" ALTER COLUMN "authority_tier" SET DEFAULT 'draft';--> statement-breakpoint
ALTER TABLE "uploaded_file" ALTER COLUMN "authority_tier" SET DEFAULT 'draft';--> statement-breakpoint
ALTER TABLE "data_source" ADD COLUMN "sensitivity" text DEFAULT 'public' NOT NULL;--> statement-breakpoint
ALTER TABLE "provider_credential" ADD COLUMN "data_locality" text DEFAULT 'external' NOT NULL;--> statement-breakpoint
ALTER TABLE "source_document" ADD COLUMN "sensitivity" text DEFAULT 'public' NOT NULL;--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD COLUMN "sensitivity" text DEFAULT 'internal' NOT NULL;--> statement-breakpoint
CREATE INDEX "source_document_sensitivity_idx" ON "source_document" USING btree ("collection_id","sensitivity");--> statement-breakpoint
-- Part 0: rank-preserving rename of the authority_tier vocabulary to the
-- corporate document-lifecycle ladder. Rewrites existing rows in place; ranks
-- are unchanged, so the retrieval floor and provenance envelope behave identically.
UPDATE "data_source" SET "authority_tier" = CASE "authority_tier"
  WHEN 'user_generated' THEN 'unverified'
  WHEN 'general_web' THEN 'draft'
  WHEN 'official_site' THEN 'reviewed'
  WHEN 'authority_guidance' THEN 'approved'
  WHEN 'primary_law' THEN 'contractual_or_legal'
  ELSE "authority_tier" END;--> statement-breakpoint
UPDATE "source_document" SET "authority_tier" = CASE "authority_tier"
  WHEN 'user_generated' THEN 'unverified'
  WHEN 'general_web' THEN 'draft'
  WHEN 'official_site' THEN 'reviewed'
  WHEN 'authority_guidance' THEN 'approved'
  WHEN 'primary_law' THEN 'contractual_or_legal'
  ELSE "authority_tier" END;--> statement-breakpoint
UPDATE "uploaded_file" SET "authority_tier" = CASE "authority_tier"
  WHEN 'user_generated' THEN 'unverified'
  WHEN 'general_web' THEN 'draft'
  WHEN 'official_site' THEN 'reviewed'
  WHEN 'authority_guidance' THEN 'approved'
  WHEN 'primary_law' THEN 'contractual_or_legal'
  ELSE "authority_tier" END;