CREATE TABLE "otel_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"severity_number" integer NOT NULL,
	"severity_text" text,
	"body" text NOT NULL,
	"trace_id" text,
	"span_id" text,
	"service" text NOT NULL,
	"scope" text,
	"attributes" jsonb NOT NULL,
	"resource_attributes" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "otel_span" (
	"trace_id" text NOT NULL,
	"span_id" text NOT NULL,
	"parent_span_id" text,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"service" text NOT NULL,
	"scope" text,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone NOT NULL,
	"duration_ms" double precision NOT NULL,
	"status_code" text NOT NULL,
	"status_message" text,
	"attributes" jsonb NOT NULL,
	"resource_attributes" jsonb NOT NULL,
	"events" jsonb NOT NULL,
	CONSTRAINT "otel_span_trace_id_span_id_pk" PRIMARY KEY("trace_id","span_id")
);
--> statement-breakpoint
CREATE INDEX "otel_log_ts_idx" ON "otel_log" USING btree ("ts");--> statement-breakpoint
CREATE INDEX "otel_log_severity_ts_idx" ON "otel_log" USING btree ("severity_number","ts");--> statement-breakpoint
CREATE INDEX "otel_log_trace_idx" ON "otel_log" USING btree ("trace_id");--> statement-breakpoint
CREATE INDEX "otel_span_started_idx" ON "otel_span" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "otel_span_root_started_idx" ON "otel_span" USING btree ("started_at") WHERE parent_span_id IS NULL;