ALTER TABLE "service" ADD COLUMN "origin" text DEFAULT 'created' NOT NULL;--> statement-breakpoint
ALTER TABLE "service" ADD COLUMN "migration_reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "service" ADD COLUMN "migration_reviewed_by" text;--> statement-breakpoint
ALTER TABLE "service_channel" ADD COLUMN "publication_target" jsonb;--> statement-breakpoint
ALTER TABLE "service_channel" ADD COLUMN "last_publish_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "service_channel" ADD COLUMN "last_publish_error" text;--> statement-breakpoint
ALTER TABLE "service_channel" ADD COLUMN "access_acknowledged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "service_channel" ADD COLUMN "access_acknowledged_by" text;