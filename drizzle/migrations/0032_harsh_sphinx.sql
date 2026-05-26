CREATE TABLE "queue_metric_snapshot" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ts" timestamp with time zone DEFAULT now() NOT NULL,
	"queue_name" text NOT NULL,
	"active_count" integer NOT NULL,
	"waiting_count" integer NOT NULL,
	"delayed_count" integer NOT NULL,
	"failed_count" integer NOT NULL,
	"completed_count" integer NOT NULL,
	"max_concurrency" integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX "queue_metric_snapshot_ts_idx" ON "queue_metric_snapshot" USING btree ("ts");--> statement-breakpoint
CREATE INDEX "queue_metric_snapshot_queue_ts_idx" ON "queue_metric_snapshot" USING btree ("queue_name","ts");--> statement-breakpoint
CREATE INDEX "crawl_run_created_at_idx" ON "crawl_run" USING btree ("created_at");