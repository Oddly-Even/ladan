ALTER TABLE "eval_question" ADD COLUMN "expected_tools" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "eval_question" ADD COLUMN "no_tool_expected" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "eval_question" ADD COLUMN "recipe_id" text;--> statement-breakpoint
ALTER TABLE "eval_question" ADD COLUMN "recipe_args" jsonb;--> statement-breakpoint
ALTER TABLE "eval_result" ADD COLUMN "transcript" jsonb;--> statement-breakpoint
ALTER TABLE "eval_result" ADD COLUMN "called_any_tool" boolean;--> statement-breakpoint
ALTER TABLE "eval_result" ADD COLUMN "knowledge_calls" integer;--> statement-breakpoint
ALTER TABLE "eval_result" ADD COLUMN "routing_first_correct" boolean;--> statement-breakpoint
ALTER TABLE "eval_result" ADD COLUMN "routing_any_correct" boolean;--> statement-breakpoint
ALTER TABLE "eval_result" ADD COLUMN "extraneous_calls" integer;--> statement-breakpoint
ALTER TABLE "eval_result" ADD COLUMN "steps_used" integer;