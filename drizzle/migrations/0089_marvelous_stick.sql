CREATE TABLE "query_signal" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigserial NOT NULL,
	"ts" timestamp with time zone DEFAULT now() NOT NULL,
	"tool_kind" text NOT NULL,
	"tool_name" text,
	"query_text" text NOT NULL,
	"mcp_server_id" uuid,
	"mcp_session_id" text,
	"collection_id" uuid,
	"hit_count" integer NOT NULL,
	"top_score" real,
	"groundedness" real,
	"result" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "query_signal_seq_uq" ON "query_signal" USING btree ("seq");--> statement-breakpoint
CREATE INDEX "query_signal_ts_idx" ON "query_signal" USING btree ("ts");--> statement-breakpoint
CREATE INDEX "query_signal_tool_ts_idx" ON "query_signal" USING btree ("tool_kind","ts");--> statement-breakpoint
CREATE INDEX "query_signal_server_ts_idx" ON "query_signal" USING btree ("mcp_server_id","ts");--> statement-breakpoint
CREATE INDEX "query_signal_coll_ts_idx" ON "query_signal" USING btree ("collection_id","ts");