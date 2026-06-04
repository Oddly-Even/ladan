CREATE TABLE "storage_metric_snapshot" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ts" timestamp with time zone DEFAULT now() NOT NULL,
	"db_bytes" bigint NOT NULL,
	"s3_bytes" bigint NOT NULL,
	"s3_object_count" bigint NOT NULL,
	"tracked_bytes" bigint NOT NULL,
	"file_count" bigint NOT NULL,
	"chunk_count" bigint NOT NULL,
	"embedding_cache_rows" bigint NOT NULL,
	"collection_count" bigint NOT NULL,
	"table_sizes" jsonb NOT NULL
);
--> statement-breakpoint
CREATE INDEX "storage_metric_snapshot_ts_idx" ON "storage_metric_snapshot" USING btree ("ts");