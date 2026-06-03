CREATE TABLE "eval_question" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"eval_set_id" uuid NOT NULL,
	"query" text NOT NULL,
	"expected_source_ids" text[] DEFAULT '{}' NOT NULL,
	"expected_sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "eval_result" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"eval_run_id" uuid NOT NULL,
	"eval_question_id" uuid NOT NULL,
	"variant" text NOT NULL,
	"hits" jsonb NOT NULL,
	"hit_ids" text[] NOT NULL,
	"hit_scores" real[] NOT NULL,
	"precision_at_k" real[] NOT NULL,
	"mrr" real NOT NULL,
	"ndcg" real NOT NULL,
	"judge_score" real,
	"judge_reasoning" text,
	"trace_id" text,
	"latency_ms" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "eval_run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"eval_set_id" uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"config_a" jsonb NOT NULL,
	"config_b" jsonb,
	"judge_completion_model_id" uuid,
	"status" text NOT NULL,
	"summary" jsonb,
	"error" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "eval_set" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"collection_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"match_grain" text DEFAULT 'document' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "eval_question" ADD CONSTRAINT "eval_question_eval_set_id_eval_set_id_fk" FOREIGN KEY ("eval_set_id") REFERENCES "public"."eval_set"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_result" ADD CONSTRAINT "eval_result_eval_run_id_eval_run_id_fk" FOREIGN KEY ("eval_run_id") REFERENCES "public"."eval_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_result" ADD CONSTRAINT "eval_result_eval_question_id_eval_question_id_fk" FOREIGN KEY ("eval_question_id") REFERENCES "public"."eval_question"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_run" ADD CONSTRAINT "eval_run_eval_set_id_eval_set_id_fk" FOREIGN KEY ("eval_set_id") REFERENCES "public"."eval_set"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_run" ADD CONSTRAINT "eval_run_collection_id_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_run" ADD CONSTRAINT "eval_run_judge_completion_model_id_completion_model_id_fk" FOREIGN KEY ("judge_completion_model_id") REFERENCES "public"."completion_model"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_set" ADD CONSTRAINT "eval_set_collection_id_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "eval_question_set_idx" ON "eval_question" USING btree ("eval_set_id");--> statement-breakpoint
CREATE UNIQUE INDEX "eval_result_run_q_variant_uq" ON "eval_result" USING btree ("eval_run_id","eval_question_id","variant");--> statement-breakpoint
CREATE INDEX "eval_result_run_idx" ON "eval_result" USING btree ("eval_run_id");--> statement-breakpoint
CREATE INDEX "eval_run_set_idx" ON "eval_run" USING btree ("eval_set_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "eval_run_one_active_per_set" ON "eval_run" USING btree ("eval_set_id") WHERE "eval_run"."status" IN ('queued', 'running');--> statement-breakpoint
CREATE INDEX "eval_set_collection_idx" ON "eval_set" USING btree ("collection_id");