CREATE TABLE "eneo_connection" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"label" text NOT NULL,
	"base_url" text NOT NULL,
	"host" text NOT NULL,
	"service_key_encrypted" "bytea" NOT NULL,
	"service_key_preview" text NOT NULL,
	"callback_api_key_id" uuid,
	"eneo_config" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "eneo_connection" ADD CONSTRAINT "eneo_connection_callback_api_key_id_api_key_id_fk" FOREIGN KEY ("callback_api_key_id") REFERENCES "public"."api_key"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "eneo_connection_label_uq" ON "eneo_connection" USING btree ("label");--> statement-breakpoint
CREATE UNIQUE INDEX "eneo_connection_host_uq" ON "eneo_connection" USING btree ("host");