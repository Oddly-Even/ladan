CREATE TABLE "recipe_override" (
	"id" text PRIMARY KEY DEFAULT 'singleton' NOT NULL,
	"recipes" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recipe_override_singleton" CHECK ("recipe_override"."id" = 'singleton')
);
