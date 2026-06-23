CREATE TABLE "tag_vocabulary" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"label" text NOT NULL,
	"description" text,
	"facet" text,
	"status" text DEFAULT 'candidate' NOT NULL,
	"source" text DEFAULT 'operator' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "tag_vocabulary_key_uq" ON "tag_vocabulary" USING btree ("key");--> statement-breakpoint
CREATE INDEX "tag_vocabulary_status_idx" ON "tag_vocabulary" USING btree ("status");