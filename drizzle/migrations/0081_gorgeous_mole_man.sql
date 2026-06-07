DROP INDEX "eval_set_collection_idx";--> statement-breakpoint
ALTER TABLE "eval_result" ALTER COLUMN "hits" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "eval_result" ALTER COLUMN "hit_ids" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "eval_result" ALTER COLUMN "hit_scores" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "eval_result" ALTER COLUMN "precision_at_k" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "eval_result" ALTER COLUMN "mrr" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "eval_result" ALTER COLUMN "ndcg" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "eval_run" ALTER COLUMN "collection_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "eval_run" ALTER COLUMN "config_a" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "eval_set" ALTER COLUMN "collection_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "eval_question" ADD COLUMN "reference_answer" text;--> statement-breakpoint
ALTER TABLE "eval_result" ADD COLUMN "metric_kind" text NOT NULL;--> statement-breakpoint
ALTER TABLE "eval_result" ADD COLUMN "resolved_collection_ids" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "eval_result" ADD COLUMN "answer_text" text;--> statement-breakpoint
ALTER TABLE "eval_result" ADD COLUMN "citations" jsonb;--> statement-breakpoint
ALTER TABLE "eval_result" ADD COLUMN "citation_precision" real;--> statement-breakpoint
ALTER TABLE "eval_result" ADD COLUMN "citation_recall" real;--> statement-breakpoint
ALTER TABLE "eval_result" ADD COLUMN "answer_score" real;--> statement-breakpoint
ALTER TABLE "eval_result" ADD COLUMN "answer_reasoning" text;--> statement-breakpoint
ALTER TABLE "eval_run" ADD COLUMN "arm_a" jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "eval_run" ADD COLUMN "arm_b" jsonb;--> statement-breakpoint
ALTER TABLE "eval_set" ADD COLUMN "embedding_model_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "eval_set" ADD CONSTRAINT "eval_set_embedding_model_id_embedding_model_id_fk" FOREIGN KEY ("embedding_model_id") REFERENCES "public"."embedding_model"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "eval_set_embedding_model_idx" ON "eval_set" USING btree ("embedding_model_id");