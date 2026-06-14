CREATE TABLE "grant_target_binding" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"api_key_id" uuid NOT NULL,
	"target_type" text NOT NULL,
	"connection_id" uuid NOT NULL,
	"target_ref" text NOT NULL,
	"tool_server_urls" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "grant_target_binding" ADD CONSTRAINT "grant_target_binding_api_key_id_api_key_id_fk" FOREIGN KEY ("api_key_id") REFERENCES "public"."api_key"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "grant_target_binding_api_key_uq" ON "grant_target_binding" USING btree ("api_key_id");