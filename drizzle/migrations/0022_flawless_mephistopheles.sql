CREATE TABLE "user" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"username" text NOT NULL,
	"display_name" text NOT NULL,
	"email" text,
	"password_hash" text,
	"must_change_credentials" boolean DEFAULT false NOT NULL,
	"idp_subject" text,
	"idp_issuer" text,
	"source" text NOT NULL,
	"disabled_at" timestamp with time zone,
	"last_login_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_username_unique" UNIQUE("username"),
	CONSTRAINT "user_credential_check" CHECK (("user"."source" = 'local' AND "user"."password_hash" IS NOT NULL)
       OR ("user"."source" = 'idp' AND "user"."idp_subject" IS NOT NULL AND "user"."idp_issuer" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "user_idp_subject_uq" ON "user" USING btree ("idp_issuer","idp_subject");