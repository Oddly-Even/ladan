ALTER TABLE "usage_event" ADD COLUMN "eval_run_id" uuid;--> statement-breakpoint
CREATE INDEX "usage_event_eval_run_ts_idx" ON "usage_event" USING btree ("eval_run_id","ts");