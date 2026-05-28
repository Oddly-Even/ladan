CREATE TABLE "resource_tag" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"resource_type" text NOT NULL,
	"resource_id" uuid NOT NULL,
	"key" text NOT NULL,
	"label" text NOT NULL,
	"kind" text DEFAULT 'user' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "resource_tag_resource_key_uq" ON "resource_tag" USING btree ("resource_type","resource_id","key");--> statement-breakpoint
CREATE INDEX "resource_tag_resource_idx" ON "resource_tag" USING btree ("resource_type","resource_id");--> statement-breakpoint
CREATE INDEX "resource_tag_key_idx" ON "resource_tag" USING btree ("key");