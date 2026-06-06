CREATE TABLE "config_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigserial NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"spec" jsonb NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"content_hash" text NOT NULL,
	"parent_id" uuid,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"activated_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "chunk" DROP CONSTRAINT "chunk_embedding_model_id_embedding_model_id_fk";
--> statement-breakpoint
ALTER TABLE "collection" DROP CONSTRAINT "collection_embedding_model_id_embedding_model_id_fk";
--> statement-breakpoint
ALTER TABLE "collection_embedding_model" DROP CONSTRAINT "collection_embedding_model_embedding_model_id_embedding_model_id_fk";
--> statement-breakpoint
ALTER TABLE "completion_model" DROP CONSTRAINT "completion_model_provider_credential_id_provider_credential_id_fk";
--> statement-breakpoint
ALTER TABLE "embedding_model" DROP CONSTRAINT "embedding_model_provider_credential_id_provider_credential_id_fk";
--> statement-breakpoint
ALTER TABLE "model_migration" DROP CONSTRAINT "model_migration_from_model_id_embedding_model_id_fk";
--> statement-breakpoint
ALTER TABLE "model_migration" DROP CONSTRAINT "model_migration_to_model_id_embedding_model_id_fk";
--> statement-breakpoint
ALTER TABLE "rerank_model" DROP CONSTRAINT "rerank_model_provider_credential_id_provider_credential_id_fk";
--> statement-breakpoint
ALTER TABLE "source_document" DROP CONSTRAINT "source_document_embedding_model_id_embedding_model_id_fk";
--> statement-breakpoint
ALTER TABLE "transcription_model" DROP CONSTRAINT "transcription_model_provider_credential_id_provider_credential_id_fk";
--> statement-breakpoint
ALTER TABLE "uploaded_file" DROP CONSTRAINT "uploaded_file_embedding_model_id_embedding_model_id_fk";
--> statement-breakpoint
CREATE UNIQUE INDEX "config_version_seq_uq" ON "config_version" USING btree ("seq");--> statement-breakpoint
CREATE UNIQUE INDEX "config_version_one_active" ON "config_version" USING btree ("status") WHERE "config_version"."status" = 'active';--> statement-breakpoint
CREATE INDEX "config_version_status_idx" ON "config_version" USING btree ("status");--> statement-breakpoint
ALTER TABLE "chunk" ADD CONSTRAINT "chunk_embedding_model_id_embedding_model_id_fk" FOREIGN KEY ("embedding_model_id") REFERENCES "public"."embedding_model"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection" ADD CONSTRAINT "collection_embedding_model_id_embedding_model_id_fk" FOREIGN KEY ("embedding_model_id") REFERENCES "public"."embedding_model"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_embedding_model" ADD CONSTRAINT "collection_embedding_model_embedding_model_id_embedding_model_id_fk" FOREIGN KEY ("embedding_model_id") REFERENCES "public"."embedding_model"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "completion_model" ADD CONSTRAINT "completion_model_provider_credential_id_provider_credential_id_fk" FOREIGN KEY ("provider_credential_id") REFERENCES "public"."provider_credential"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embedding_model" ADD CONSTRAINT "embedding_model_provider_credential_id_provider_credential_id_fk" FOREIGN KEY ("provider_credential_id") REFERENCES "public"."provider_credential"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_migration" ADD CONSTRAINT "model_migration_from_model_id_embedding_model_id_fk" FOREIGN KEY ("from_model_id") REFERENCES "public"."embedding_model"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_migration" ADD CONSTRAINT "model_migration_to_model_id_embedding_model_id_fk" FOREIGN KEY ("to_model_id") REFERENCES "public"."embedding_model"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rerank_model" ADD CONSTRAINT "rerank_model_provider_credential_id_provider_credential_id_fk" FOREIGN KEY ("provider_credential_id") REFERENCES "public"."provider_credential"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_document" ADD CONSTRAINT "source_document_embedding_model_id_embedding_model_id_fk" FOREIGN KEY ("embedding_model_id") REFERENCES "public"."embedding_model"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcription_model" ADD CONSTRAINT "transcription_model_provider_credential_id_provider_credential_id_fk" FOREIGN KEY ("provider_credential_id") REFERENCES "public"."provider_credential"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD CONSTRAINT "uploaded_file_embedding_model_id_embedding_model_id_fk" FOREIGN KEY ("embedding_model_id") REFERENCES "public"."embedding_model"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection" DROP COLUMN "externally_managed";--> statement-breakpoint
ALTER TABLE "mcp_server" DROP COLUMN "externally_managed";