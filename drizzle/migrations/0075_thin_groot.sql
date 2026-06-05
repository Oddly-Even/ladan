CREATE TABLE "config_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigserial NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"spec" jsonb NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"content_hash" text NOT NULL,
	"parent_id" uuid,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"activated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "config_version_seq_uq" ON "config_version" USING btree ("seq");--> statement-breakpoint
CREATE UNIQUE INDEX "config_version_one_active" ON "config_version" USING btree ("status") WHERE "config_version"."status" = 'active';--> statement-breakpoint
CREATE INDEX "config_version_status_idx" ON "config_version" USING btree ("status");