CREATE TABLE "openwebui_connection" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"label" text NOT NULL,
	"base_url" text NOT NULL,
	"admin_token_encrypted" "bytea" NOT NULL,
	"admin_token_preview" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "openwebui_connection_label_uq" ON "openwebui_connection" USING btree ("label");