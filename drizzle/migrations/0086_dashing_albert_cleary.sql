ALTER TABLE "api_key" ADD COLUMN "trust_forwarded_user" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "api_key" ADD COLUMN "forwarded_header_profile" text;--> statement-breakpoint
ALTER TABLE "api_key" ADD COLUMN "require_user" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "api_key" ADD COLUMN "min_assurance" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "api_key" ADD COLUMN "user_allow_emails" jsonb;--> statement-breakpoint
ALTER TABLE "api_key" ADD COLUMN "user_allow_domains" jsonb;--> statement-breakpoint
ALTER TABLE "api_key" ADD COLUMN "user_deny_emails" jsonb;--> statement-breakpoint
ALTER TABLE "api_key" ADD COLUMN "allowed_tenants" jsonb;--> statement-breakpoint
ALTER TABLE "api_key" ADD COLUMN "ip_allow_cidrs" jsonb;--> statement-breakpoint
ALTER TABLE "api_key" ADD CONSTRAINT "api_key_forwarded_profile_requires_trust" CHECK ("api_key"."trust_forwarded_user" OR "api_key"."forwarded_header_profile" IS NULL);