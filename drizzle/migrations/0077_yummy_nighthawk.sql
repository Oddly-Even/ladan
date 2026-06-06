CREATE TABLE "openwebui_content" (
	"id" text PRIMARY KEY DEFAULT 'singleton' NOT NULL,
	"assistant_name" text,
	"assistant_system_prompt" text,
	"banner_content" text,
	"banner_type" text,
	"prompt_recipes" jsonb,
	"suggestion_prompts" text[],
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "openwebui_content_singleton" CHECK ("openwebui_content"."id" = 'singleton')
);
