CREATE TABLE "instance_settings" (
	"id" text PRIMARY KEY DEFAULT 'singleton' NOT NULL,
	"instance_name" text,
	"timezone" text,
	"default_locale" text,
	"accent_color" text,
	"chat_display_name" text,
	"welcome_message" text,
	"logo_object_key" text,
	"logo_mime" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "instance_settings_singleton" CHECK ("instance_settings"."id" = 'singleton')
);
