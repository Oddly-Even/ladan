CREATE TABLE "space_topic" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"collection_id" uuid NOT NULL,
	"parent_topic_id" uuid,
	"depth" integer DEFAULT 0 NOT NULL,
	"label_sv" text NOT NULL,
	"label_en" text NOT NULL,
	"doc_count" integer NOT NULL,
	"freshness" timestamp with time zone,
	"embedding_model_key" integer NOT NULL,
	"centroid" real[] NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "space_topic_document" (
	"space_topic_id" uuid NOT NULL,
	"source_document_id" uuid NOT NULL,
	"distance" real NOT NULL,
	CONSTRAINT "space_topic_document_space_topic_id_source_document_id_pk" PRIMARY KEY("space_topic_id","source_document_id")
);
--> statement-breakpoint
CREATE TABLE "topic_mine_state" (
	"collection_id" uuid PRIMARY KEY NOT NULL,
	"doc_count" integer NOT NULL,
	"last_doc_at" timestamp with time zone,
	"mined_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "space_topic" ADD CONSTRAINT "space_topic_collection_id_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_topic" ADD CONSTRAINT "space_topic_parent_topic_id_space_topic_id_fk" FOREIGN KEY ("parent_topic_id") REFERENCES "public"."space_topic"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_topic_document" ADD CONSTRAINT "space_topic_document_space_topic_id_space_topic_id_fk" FOREIGN KEY ("space_topic_id") REFERENCES "public"."space_topic"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_topic_document" ADD CONSTRAINT "space_topic_document_source_document_id_source_document_id_fk" FOREIGN KEY ("source_document_id") REFERENCES "public"."source_document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topic_mine_state" ADD CONSTRAINT "topic_mine_state_collection_id_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "space_topic_coll_idx" ON "space_topic" USING btree ("collection_id","depth");--> statement-breakpoint
CREATE INDEX "space_topic_document_doc_idx" ON "space_topic_document" USING btree ("source_document_id");