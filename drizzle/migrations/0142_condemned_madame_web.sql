CREATE TABLE "morning_brief" (
	"day" text NOT NULL,
	"locale" text NOT NULL,
	"facts_signature" text NOT NULL,
	"status" text NOT NULL,
	"enrichment" jsonb,
	"generated_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "morning_brief_day_locale_pk" PRIMARY KEY("day","locale")
);
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "query_tracking_enabled" boolean;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "brief_last_visit_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "brief_prev_visit_at" timestamp with time zone;