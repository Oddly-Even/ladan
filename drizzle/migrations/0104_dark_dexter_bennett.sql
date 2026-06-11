CREATE TABLE "pii_safe_value" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"value" text NOT NULL,
	"comment" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "source_document" ADD COLUMN "pii_matches" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "pii_safe_value_kind_value_uq" ON "pii_safe_value" USING btree ("kind","value");--> statement-breakpoint
CREATE INDEX "source_document_pii_matches_gin" ON "source_document" USING gin ("pii_matches" jsonb_path_ops) WHERE pii_matches IS NOT NULL AND pii_matches <> '{}'::jsonb;