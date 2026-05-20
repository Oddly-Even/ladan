ALTER TABLE "completion_model" ADD COLUMN "is_default" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "embedding_model" ADD COLUMN "is_default" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "completion_model_one_default" ON "completion_model" USING btree ("is_default") WHERE "completion_model"."is_default" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "embedding_model_one_default" ON "embedding_model" USING btree ("is_default") WHERE "embedding_model"."is_default" = true;