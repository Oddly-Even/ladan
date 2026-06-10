DROP TABLE "api_key_mcp_server" CASCADE;--> statement-breakpoint
ALTER TABLE "api_key" DROP COLUMN "scope_kind";--> statement-breakpoint
ALTER TABLE "api_key" DROP COLUMN "api_access";--> statement-breakpoint
ALTER TABLE "api_key" DROP COLUMN "provisioning";