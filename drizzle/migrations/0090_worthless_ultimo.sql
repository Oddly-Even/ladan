CREATE TABLE "gap_cluster" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"collection_id" uuid,
	"embedding_model_key" integer NOT NULL,
	"theme_label" text NOT NULL,
	"suggested_action" text NOT NULL,
	"example_queries" jsonb NOT NULL,
	"signal_kinds" jsonb NOT NULL,
	"query_count" integer NOT NULL,
	"centroid" real[] NOT NULL,
	"first_seen" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gap_mine_state" (
	"id" text PRIMARY KEY DEFAULT 'singleton' NOT NULL,
	"last_seq" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "gap_cluster_status_idx" ON "gap_cluster" USING btree ("status","last_seen");--> statement-breakpoint
CREATE INDEX "gap_cluster_coll_idx" ON "gap_cluster" USING btree ("collection_id","status");