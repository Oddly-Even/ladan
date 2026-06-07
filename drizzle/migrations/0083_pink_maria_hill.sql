CREATE TABLE "eval_set_collection" (
	"eval_set_id" uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	CONSTRAINT "eval_set_collection_eval_set_id_collection_id_pk" PRIMARY KEY("eval_set_id","collection_id")
);
--> statement-breakpoint
ALTER TABLE "eval_set" DROP CONSTRAINT "eval_set_embedding_model_id_embedding_model_id_fk";
--> statement-breakpoint
DROP INDEX "eval_set_embedding_model_idx";--> statement-breakpoint
ALTER TABLE "eval_set_collection" ADD CONSTRAINT "eval_set_collection_eval_set_id_eval_set_id_fk" FOREIGN KEY ("eval_set_id") REFERENCES "public"."eval_set"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_set_collection" ADD CONSTRAINT "eval_set_collection_collection_id_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "eval_set_collection_set_idx" ON "eval_set_collection" USING btree ("eval_set_id");--> statement-breakpoint
ALTER TABLE "eval_set" DROP COLUMN "embedding_model_id";