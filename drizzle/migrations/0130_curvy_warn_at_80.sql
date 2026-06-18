ALTER TABLE "cost_cap" ADD COLUMN "warn_at_80" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "cost_cap" DROP COLUMN "enabled";
