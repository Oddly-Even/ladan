CREATE TABLE "as_signing_key" (
	"kid" text PRIMARY KEY NOT NULL,
	"alg" text DEFAULT 'ES256' NOT NULL,
	"private_key_enc" "bytea" NOT NULL,
	"public_jwk" jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retired_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "as_signing_key_one_active" ON "as_signing_key" USING btree ("status") WHERE "as_signing_key"."status" = 'active';