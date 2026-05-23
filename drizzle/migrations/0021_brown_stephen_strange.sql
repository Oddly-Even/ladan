CREATE TABLE "api_key" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"token_preview" text NOT NULL,
	"token_lookup_prefix" text NOT NULL,
	"scope_kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "api_key_mcp_server" (
	"api_key_id" uuid NOT NULL,
	"mcp_server_id" uuid NOT NULL,
	CONSTRAINT "api_key_mcp_server_api_key_id_mcp_server_id_pk" PRIMARY KEY("api_key_id","mcp_server_id")
);
--> statement-breakpoint
ALTER TABLE "mcp_server" DROP CONSTRAINT "mcp_server_auth_config_check";--> statement-breakpoint
UPDATE "mcp_server" SET "auth_mode" = 'api_key' WHERE "auth_mode" = 'static_bearer';--> statement-breakpoint
ALTER TABLE "mcp_server" ALTER COLUMN "auth_mode" SET DEFAULT 'api_key';--> statement-breakpoint
ALTER TABLE "api_key_mcp_server" ADD CONSTRAINT "api_key_mcp_server_api_key_id_api_key_id_fk" FOREIGN KEY ("api_key_id") REFERENCES "public"."api_key"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_key_mcp_server" ADD CONSTRAINT "api_key_mcp_server_mcp_server_id_mcp_server_id_fk" FOREIGN KEY ("mcp_server_id") REFERENCES "public"."mcp_server"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "api_key_lookup_prefix_idx" ON "api_key" USING btree ("token_lookup_prefix");--> statement-breakpoint
ALTER TABLE "mcp_server" DROP COLUMN "mcp_token_hash";--> statement-breakpoint
ALTER TABLE "mcp_server" DROP COLUMN "mcp_token_preview";