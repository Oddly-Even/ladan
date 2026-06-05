-- `host` is NOT NULL + uniquely indexed, but existing rows have no value yet.
-- Add nullable, backfill the host from base_url, then enforce NOT NULL and the
-- unique index — a bare `ADD COLUMN ... NOT NULL` would fail on existing rows.
ALTER TABLE "openwebui_connection" ADD COLUMN "host" text;--> statement-breakpoint
UPDATE "openwebui_connection" SET "host" = regexp_replace("base_url", '^[a-z]+://([^/]+).*$', '\1');--> statement-breakpoint
ALTER TABLE "openwebui_connection" ALTER COLUMN "host" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "openwebui_connection" ADD COLUMN "callback_api_key_id" uuid;--> statement-breakpoint
ALTER TABLE "openwebui_connection" ADD COLUMN "owui_config" jsonb;--> statement-breakpoint
ALTER TABLE "openwebui_connection" ADD CONSTRAINT "openwebui_connection_callback_api_key_id_api_key_id_fk" FOREIGN KEY ("callback_api_key_id") REFERENCES "public"."api_key"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "openwebui_connection_host_uq" ON "openwebui_connection" USING btree ("host");