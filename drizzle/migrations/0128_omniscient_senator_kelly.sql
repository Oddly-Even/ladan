CREATE TABLE "goal_example_setting" (
	"id" text PRIMARY KEY DEFAULT 'singleton' NOT NULL,
	"examples" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "goal_example_setting_singleton" CHECK ("goal_example_setting"."id" = 'singleton')
);
