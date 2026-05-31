CREATE TABLE "transcription_model" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"provider_credential_id" uuid NOT NULL,
	"model_name" text NOT NULL,
	"pricing_currency" text,
	"price_per_minute" numeric(18, 8),
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "transcription_model_pricing_currency_format" CHECK ("transcription_model"."pricing_currency" IS NULL OR "transcription_model"."pricing_currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "transcription_model_price_currency_consistency" CHECK (("transcription_model"."pricing_currency" IS NULL) = ("transcription_model"."price_per_minute" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "usage_event" ADD COLUMN "audio_seconds" integer;--> statement-breakpoint
ALTER TABLE "transcription_model" ADD CONSTRAINT "transcription_model_provider_credential_id_provider_credential_id_fk" FOREIGN KEY ("provider_credential_id") REFERENCES "public"."provider_credential"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "transcription_model_provider_model_uq" ON "transcription_model" USING btree ("provider_credential_id","model_name");--> statement-breakpoint
CREATE UNIQUE INDEX "transcription_model_one_default" ON "transcription_model" USING btree ("is_default") WHERE "transcription_model"."is_default" = true;