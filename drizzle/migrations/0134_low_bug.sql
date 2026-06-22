ALTER TABLE "query_signal" ADD COLUMN "api_key_id" uuid;--> statement-breakpoint
ALTER TABLE "query_signal" ADD COLUMN "trace_id" text;--> statement-breakpoint
CREATE INDEX "query_signal_apikey_ts_idx" ON "query_signal" USING btree ("api_key_id","ts");