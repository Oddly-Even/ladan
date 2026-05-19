CREATE TABLE "usage_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ts" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"provider" text NOT NULL,
	"model_kind" text NOT NULL,
	"model_id" uuid,
	"model_name" text NOT NULL,
	"input_tokens" integer NOT NULL,
	"output_tokens" integer,
	"cached_input_tokens" integer,
	"reasoning_tokens" integer,
	"cost_currency" text,
	"cost_input" numeric(18, 8),
	"cost_output" numeric(18, 8),
	"cost_total" numeric(18, 8),
	"latency_ms" integer NOT NULL,
	"call_phase" text NOT NULL,
	"mcp_server_id" uuid,
	"mcp_session_id" text,
	"tool_name" text,
	"collection_id" uuid,
	"uploaded_file_id" uuid,
	"crawl_run_id" uuid,
	"department_id" uuid,
	"trace_id" text,
	"span_id" text,
	"error" text,
	CONSTRAINT "usage_event_cost_currency_format" CHECK ("usage_event"."cost_currency" IS NULL OR "usage_event"."cost_currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "usage_event_cost_currency_consistency" CHECK (("usage_event"."cost_total" IS NULL AND "usage_event"."cost_currency" IS NULL)
       OR ("usage_event"."cost_total" IS NOT NULL AND "usage_event"."cost_currency" IS NOT NULL)),
	CONSTRAINT "usage_event_embed_no_output_cost" CHECK ("usage_event"."kind" = 'complete' OR ("usage_event"."output_tokens" IS NULL AND "usage_event"."cost_output" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "completion_model" ADD COLUMN "pricing_currency" text;--> statement-breakpoint
ALTER TABLE "completion_model" ADD COLUMN "input_price_per_million" numeric(18, 8);--> statement-breakpoint
ALTER TABLE "completion_model" ADD COLUMN "output_price_per_million" numeric(18, 8);--> statement-breakpoint
ALTER TABLE "completion_model" ADD COLUMN "cached_input_price_per_million" numeric(18, 8);--> statement-breakpoint
ALTER TABLE "embedding_model" ADD COLUMN "pricing_currency" text;--> statement-breakpoint
ALTER TABLE "embedding_model" ADD COLUMN "input_price_per_million" numeric(18, 8);--> statement-breakpoint
CREATE INDEX "usage_event_ts_idx" ON "usage_event" USING btree ("ts");--> statement-breakpoint
CREATE INDEX "usage_event_phase_ts_idx" ON "usage_event" USING btree ("call_phase","ts");--> statement-breakpoint
CREATE INDEX "usage_event_server_ts_idx" ON "usage_event" USING btree ("mcp_server_id","ts");--> statement-breakpoint
CREATE INDEX "usage_event_coll_ts_idx" ON "usage_event" USING btree ("collection_id","ts");--> statement-breakpoint
CREATE INDEX "usage_event_model_ts_idx" ON "usage_event" USING btree ("model_id","ts");--> statement-breakpoint
CREATE INDEX "usage_event_dept_ts_idx" ON "usage_event" USING btree ("department_id","ts");--> statement-breakpoint
ALTER TABLE "completion_model" ADD CONSTRAINT "completion_model_pricing_currency_format" CHECK ("completion_model"."pricing_currency" IS NULL OR "completion_model"."pricing_currency" ~ '^[A-Z]{3}$');--> statement-breakpoint
ALTER TABLE "completion_model" ADD CONSTRAINT "completion_model_price_currency_consistency" CHECK (("completion_model"."pricing_currency" IS NULL
            AND "completion_model"."input_price_per_million" IS NULL
            AND "completion_model"."output_price_per_million" IS NULL
            AND "completion_model"."cached_input_price_per_million" IS NULL)
         OR ("completion_model"."pricing_currency" IS NOT NULL
            AND "completion_model"."input_price_per_million" IS NOT NULL
            AND "completion_model"."output_price_per_million" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "embedding_model" ADD CONSTRAINT "embedding_model_pricing_currency_format" CHECK ("embedding_model"."pricing_currency" IS NULL OR "embedding_model"."pricing_currency" ~ '^[A-Z]{3}$');--> statement-breakpoint
ALTER TABLE "embedding_model" ADD CONSTRAINT "embedding_model_price_currency_consistency" CHECK (("embedding_model"."pricing_currency" IS NULL) = ("embedding_model"."input_price_per_million" IS NULL));