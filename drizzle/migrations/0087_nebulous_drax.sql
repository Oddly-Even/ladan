CREATE TABLE "api_key_user_binding" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"api_key_id" uuid NOT NULL,
	"claim_type" text NOT NULL,
	"claim_value" text NOT NULL,
	"tag_key" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "api_key" ADD COLUMN "unmapped_user_access" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "api_key_user_binding" ADD CONSTRAINT "api_key_user_binding_api_key_id_api_key_id_fk" FOREIGN KEY ("api_key_id") REFERENCES "public"."api_key"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "api_key_user_binding_uq" ON "api_key_user_binding" USING btree ("api_key_id","claim_type","claim_value","tag_key");--> statement-breakpoint
CREATE INDEX "api_key_user_binding_key_idx" ON "api_key_user_binding" USING btree ("api_key_id");