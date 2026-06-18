CREATE TABLE "worker_heartbeat" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"worker_id" text NOT NULL,
	"role" text NOT NULL,
	"pid" integer NOT NULL,
	"hostname" text NOT NULL,
	"queue_name" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"current_job" text,
	CONSTRAINT "worker_heartbeat_worker_id_unique" UNIQUE("worker_id")
);
--> statement-breakpoint
CREATE INDEX "worker_heartbeat_last_seen_idx" ON "worker_heartbeat" USING btree ("last_seen_at");