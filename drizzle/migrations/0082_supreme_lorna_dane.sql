ALTER TABLE "eval_run" DROP CONSTRAINT "eval_run_collection_id_collection_id_fk";
--> statement-breakpoint
ALTER TABLE "eval_set" DROP CONSTRAINT "eval_set_collection_id_collection_id_fk";
--> statement-breakpoint
ALTER TABLE "eval_run" DROP COLUMN "collection_id";--> statement-breakpoint
ALTER TABLE "eval_run" DROP COLUMN "config_a";--> statement-breakpoint
ALTER TABLE "eval_run" DROP COLUMN "config_b";--> statement-breakpoint
ALTER TABLE "eval_set" DROP COLUMN "collection_id";