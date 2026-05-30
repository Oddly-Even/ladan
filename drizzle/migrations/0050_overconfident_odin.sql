CREATE TABLE "rerank_model" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"provider_credential_id" uuid NOT NULL,
	"model_name" text NOT NULL,
	"pricing_currency" text,
	"price_per_thousand_searches" numeric(18, 8),
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rerank_model_pricing_currency_format" CHECK ("rerank_model"."pricing_currency" IS NULL OR "rerank_model"."pricing_currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "rerank_model_price_currency_consistency" CHECK (("rerank_model"."pricing_currency" IS NULL) = ("rerank_model"."price_per_thousand_searches" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "rerank_model" ADD CONSTRAINT "rerank_model_provider_credential_id_provider_credential_id_fk" FOREIGN KEY ("provider_credential_id") REFERENCES "public"."provider_credential"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "rerank_model_provider_model_uq" ON "rerank_model" USING btree ("provider_credential_id","model_name");--> statement-breakpoint
CREATE UNIQUE INDEX "rerank_model_one_default" ON "rerank_model" USING btree ("is_default") WHERE "rerank_model"."is_default" = true;