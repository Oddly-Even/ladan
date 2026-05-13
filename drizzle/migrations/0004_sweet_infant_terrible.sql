ALTER TABLE "embedding_model" ADD COLUMN "passage_prefix" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "embedding_model" ADD COLUMN "query_prefix" text DEFAULT '' NOT NULL;