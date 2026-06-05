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
ALTER TABLE "uploaded_file" ADD CONSTRAINT "uploaded_file_embedding_model_id_embedding_model_id_fk" FOREIGN KEY ("embedding_model_id") REFERENCES "public"."embedding_model"("id") ON DELETE restrict ON UPDATE no action;