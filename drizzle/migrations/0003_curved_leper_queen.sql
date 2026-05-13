ALTER TABLE "embedding_model" ADD COLUMN "chunk_size" integer DEFAULT 512 NOT NULL;--> statement-breakpoint
ALTER TABLE "embedding_model" ADD COLUMN "chunk_overlap" integer DEFAULT 64 NOT NULL;