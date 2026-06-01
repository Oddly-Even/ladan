CREATE TABLE "collection_embedding_model" (
	"collection_id" uuid NOT NULL,
	"embedding_model_id" uuid NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_embedding_model_collection_id_embedding_model_id_pk" PRIMARY KEY("collection_id","embedding_model_id")
);
--> statement-breakpoint
CREATE TABLE "model_migration" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"from_model_id" uuid NOT NULL,
	"to_model_id" uuid NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "model_migration_collection" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"migration_id" uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"chunks_total" integer DEFAULT 0 NOT NULL,
	"chunks_done" integer DEFAULT 0 NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "collection_embedding_model" ADD CONSTRAINT "collection_embedding_model_collection_id_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_embedding_model" ADD CONSTRAINT "collection_embedding_model_embedding_model_id_embedding_model_id_fk" FOREIGN KEY ("embedding_model_id") REFERENCES "public"."embedding_model"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_migration" ADD CONSTRAINT "model_migration_from_model_id_embedding_model_id_fk" FOREIGN KEY ("from_model_id") REFERENCES "public"."embedding_model"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_migration" ADD CONSTRAINT "model_migration_to_model_id_embedding_model_id_fk" FOREIGN KEY ("to_model_id") REFERENCES "public"."embedding_model"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_migration_collection" ADD CONSTRAINT "model_migration_collection_migration_id_model_migration_id_fk" FOREIGN KEY ("migration_id") REFERENCES "public"."model_migration"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_migration_collection" ADD CONSTRAINT "model_migration_collection_collection_id_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "collection_embedding_model_one_active" ON "collection_embedding_model" USING btree ("collection_id") WHERE "collection_embedding_model"."role" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "model_migration_collection_uq" ON "model_migration_collection" USING btree ("migration_id","collection_id");--> statement-breakpoint
-- Data backfill: seed one `active` membership row per existing collection,
-- mirroring its current pinned model. MANDATORY in this migration — the
-- generalized reconcile worker (reconcile-tuple.ts) drops any `ce_*` table
-- whose model is not a member here, so without these rows the first reconcile
-- after deploy would delete every live derived table.
INSERT INTO "collection_embedding_model" ("collection_id", "embedding_model_id", "role")
SELECT "id", "embedding_model_id", 'active' FROM "collection"
ON CONFLICT DO NOTHING;