ALTER TABLE "uploaded_file" ADD COLUMN "transcript_segments" jsonb;--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD COLUMN "transcript_language" text;--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD COLUMN "duration_seconds" integer;