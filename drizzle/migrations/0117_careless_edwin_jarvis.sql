CREATE TABLE "feature_setting" (
	"feature" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "usage_event" ADD COLUMN "api_key_id" uuid;--> statement-breakpoint
CREATE INDEX "usage_event_apikey_ts_idx" ON "usage_event" USING btree ("api_key_id","ts");