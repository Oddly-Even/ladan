ALTER TABLE "completion_endpoint" ADD COLUMN "turnstile_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "completion_endpoint" DROP COLUMN "turnstile_sitekey";--> statement-breakpoint
ALTER TABLE "completion_endpoint" DROP COLUMN "turnstile_secret_encrypted";--> statement-breakpoint
ALTER TABLE "completion_endpoint" DROP COLUMN "turnstile_secret_preview";--> statement-breakpoint
ALTER TABLE "completion_endpoint" DROP COLUMN "turnstile_expected_hostname";