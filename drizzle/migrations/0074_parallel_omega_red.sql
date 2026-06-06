CREATE TABLE "completion_endpoint" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"completion_model_id" uuid NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"session_ttl_seconds" integer DEFAULT 900 NOT NULL,
	"rate_limit_per_ip" integer DEFAULT 20 NOT NULL,
	"rate_limit_window_seconds" integer DEFAULT 3600 NOT NULL,
	"chat_max_per_session" integer DEFAULT 30 NOT NULL,
	"turnstile_sitekey" text,
	"turnstile_secret_encrypted" "bytea",
	"turnstile_secret_preview" text,
	"turnstile_expected_hostname" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "completion_endpoint_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "completion_endpoint_server" (
	"endpoint_id" uuid NOT NULL,
	"mcp_server_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "completion_endpoint_server_endpoint_id_mcp_server_id_pk" PRIMARY KEY("endpoint_id","mcp_server_id")
);
--> statement-breakpoint
ALTER TABLE "completion_endpoint" ADD CONSTRAINT "completion_endpoint_completion_model_id_completion_model_id_fk" FOREIGN KEY ("completion_model_id") REFERENCES "public"."completion_model"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "completion_endpoint_server" ADD CONSTRAINT "completion_endpoint_server_endpoint_id_completion_endpoint_id_fk" FOREIGN KEY ("endpoint_id") REFERENCES "public"."completion_endpoint"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "completion_endpoint_server" ADD CONSTRAINT "completion_endpoint_server_mcp_server_id_mcp_server_id_fk" FOREIGN KEY ("mcp_server_id") REFERENCES "public"."mcp_server"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "completion_endpoint_server_endpoint_idx" ON "completion_endpoint_server" USING btree ("endpoint_id");