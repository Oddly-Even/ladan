-- `channel_ref` is the public token in `/mcp/runtime/{channelRef}`. Added
-- nullable, backfilled with 16 random hex chars per existing channel, then
-- tightened to NOT NULL + unique. New rows mint theirs in `mintChannelRef()`.
ALTER TABLE "service_channel" ADD COLUMN "channel_ref" text;--> statement-breakpoint
UPDATE "service_channel" SET "channel_ref" = encode(gen_random_bytes(8), 'hex') WHERE "channel_ref" IS NULL;--> statement-breakpoint
ALTER TABLE "service_channel" ALTER COLUMN "channel_ref" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "service_channel" ADD COLUMN "credential_mode" text DEFAULT 'api_key' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "service_channel_ref_uq" ON "service_channel" USING btree ("channel_ref");
