ALTER TABLE "api_key" ADD COLUMN "tool_exposure" text DEFAULT 'flat' NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN "kind" text DEFAULT 'template' NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN "embedding_model_id" uuid;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_embedding_model_id_embedding_model_id_fk" FOREIGN KEY ("embedding_model_id") REFERENCES "public"."embedding_model"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_server_universal_uq" ON "mcp_server" USING btree ("embedding_model_id","auth_mode") WHERE "mcp_server"."kind" = 'universal';--> statement-breakpoint
ALTER TABLE "mcp_server" DROP COLUMN "members";--> statement-breakpoint
ALTER TABLE "mcp_server" DROP COLUMN "discovery_config";