ALTER TABLE "api_key" ADD COLUMN "origin" text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "api_key" ADD COLUMN "group_label" text;--> statement-breakpoint
CREATE INDEX "api_key_origin_idx" ON "api_key" USING btree ("origin");--> statement-breakpoint
CREATE INDEX "api_key_group_label_created_idx" ON "api_key" USING btree ("group_label","created_at" DESC NULLS LAST);