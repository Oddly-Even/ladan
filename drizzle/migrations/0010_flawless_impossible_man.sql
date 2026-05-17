ALTER TABLE "uploaded_file" ALTER COLUMN "collection_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD COLUMN "mcp_server_id" uuid;--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD COLUMN "mcp_session_id" text;--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD CONSTRAINT "uploaded_file_mcp_server_id_mcp_server_id_fk" FOREIGN KEY ("mcp_server_id") REFERENCES "public"."mcp_server"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "uploaded_file_mcp_session_idx" ON "uploaded_file" USING btree ("mcp_server_id","mcp_session_id");--> statement-breakpoint
CREATE INDEX "uploaded_file_expires_at_idx" ON "uploaded_file" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD CONSTRAINT "uploaded_file_ownership_xor" CHECK (("uploaded_file"."collection_id" IS NOT NULL AND "uploaded_file"."mcp_server_id" IS NULL AND "uploaded_file"."mcp_session_id" IS NULL AND "uploaded_file"."expires_at" IS NULL)
       OR ("uploaded_file"."collection_id" IS NULL AND "uploaded_file"."mcp_server_id" IS NOT NULL AND "uploaded_file"."mcp_session_id" IS NOT NULL AND "uploaded_file"."expires_at" IS NOT NULL));