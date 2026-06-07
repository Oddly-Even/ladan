ALTER TABLE "api_key" ADD COLUMN "provisioning" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "collection" ADD COLUMN "mcp_api_key_id" uuid;--> statement-breakpoint
ALTER TABLE "collection" ADD CONSTRAINT "collection_mcp_api_key_id_api_key_id_fk" FOREIGN KEY ("mcp_api_key_id") REFERENCES "public"."api_key"("id") ON DELETE set null ON UPDATE no action;