ALTER TABLE "rerank_model" DROP CONSTRAINT "rerank_model_price_currency_consistency";--> statement-breakpoint
ALTER TABLE "rerank_model" ADD COLUMN "input_price_per_million" numeric(18, 8);--> statement-breakpoint
ALTER TABLE "rerank_model" DROP COLUMN "price_per_thousand_searches";--> statement-breakpoint
ALTER TABLE "rerank_model" ADD CONSTRAINT "rerank_model_price_currency_consistency" CHECK (("rerank_model"."pricing_currency" IS NULL) = ("rerank_model"."input_price_per_million" IS NULL));