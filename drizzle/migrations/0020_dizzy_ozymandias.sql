ALTER TABLE "mcp_server" ALTER COLUMN "mcp_token_hash" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_server" ALTER COLUMN "mcp_token_preview" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN "auth_mode" text DEFAULT 'static_bearer' NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN "required_scopes" jsonb;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_auth_config_check" CHECK (("mcp_server"."auth_mode" = 'static_bearer' AND "mcp_server"."mcp_token_hash" IS NOT NULL AND "mcp_server"."mcp_token_preview" IS NOT NULL)
       OR ("mcp_server"."auth_mode" = 'oauth' AND "mcp_server"."mcp_token_hash" IS NULL AND "mcp_server"."mcp_token_preview" IS NULL));