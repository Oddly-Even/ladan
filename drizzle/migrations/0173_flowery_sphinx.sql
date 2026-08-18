CREATE TABLE "workspace" (
	"id" text PRIMARY KEY NOT NULL,
	"mcp_server_id" uuid NOT NULL,
	"api_key_id" uuid,
	"principal_key" text,
	"origin_mcp_session_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "workspace_principal_idx" ON "workspace" USING btree ("mcp_server_id","principal_key","last_used_at");--> statement-breakpoint
CREATE INDEX "workspace_origin_session_idx" ON "workspace" USING btree ("mcp_server_id","origin_mcp_session_id");--> statement-breakpoint
CREATE INDEX "workspace_expiry_idx" ON "workspace" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "uploaded_file" DROP CONSTRAINT "uploaded_file_ownership_xor";--> statement-breakpoint
DROP INDEX "uploaded_file_mcp_session_idx";--> statement-breakpoint
ALTER TABLE "uploaded_file" RENAME COLUMN "mcp_session_id" TO "workspace_id";--> statement-breakpoint
CREATE INDEX "uploaded_file_workspace_idx" ON "uploaded_file" USING btree ("mcp_server_id","workspace_id");--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD CONSTRAINT "uploaded_file_ownership_xor" CHECK (("uploaded_file"."collection_id" IS NOT NULL AND "uploaded_file"."mcp_server_id" IS NULL AND "uploaded_file"."workspace_id" IS NULL AND "uploaded_file"."expires_at" IS NULL)
       OR ("uploaded_file"."collection_id" IS NULL AND "uploaded_file"."mcp_server_id" IS NOT NULL AND "uploaded_file"."workspace_id" IS NOT NULL AND "uploaded_file"."expires_at" IS NOT NULL)
       OR ("uploaded_file"."collection_id" IS NULL AND "uploaded_file"."mcp_server_id" IS NOT NULL AND "uploaded_file"."workspace_id" IS NULL AND "uploaded_file"."expires_at" IS NULL));
