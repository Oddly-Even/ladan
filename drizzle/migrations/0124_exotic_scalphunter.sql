ALTER TABLE "user_domain" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "user_domain" CASCADE;--> statement-breakpoint
ALTER TABLE "api_key" DROP CONSTRAINT "api_key_forwarded_profile_requires_trust";--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN "grant_id" uuid;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_grant_id_api_key_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."api_key"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_key" DROP COLUMN "trust_forwarded_user";--> statement-breakpoint
ALTER TABLE "api_key" DROP COLUMN "forwarded_header_profile";--> statement-breakpoint
ALTER TABLE "api_key" DROP COLUMN "require_user";--> statement-breakpoint
ALTER TABLE "api_key" DROP COLUMN "min_assurance";--> statement-breakpoint
ALTER TABLE "api_key" DROP COLUMN "user_allow_emails";--> statement-breakpoint
ALTER TABLE "api_key" DROP COLUMN "user_allow_domains";--> statement-breakpoint
ALTER TABLE "api_key" DROP COLUMN "user_deny_emails";--> statement-breakpoint
ALTER TABLE "api_key" DROP COLUMN "allowed_tenants";--> statement-breakpoint
ALTER TABLE "api_key" DROP COLUMN "ip_allow_cidrs";