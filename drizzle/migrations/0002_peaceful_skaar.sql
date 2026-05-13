CREATE TABLE "mcp_server" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"mcp_token_hash" text NOT NULL,
	"mcp_token_preview" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_server_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "mcp_server_tool" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mcp_server_id" uuid NOT NULL,
	"tool_kind" text NOT NULL,
	"tool_name" text NOT NULL,
	"config" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mcp_server_tool" ADD CONSTRAINT "mcp_server_tool_mcp_server_id_mcp_server_id_fk" FOREIGN KEY ("mcp_server_id") REFERENCES "public"."mcp_server"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_server_tool_name_uq" ON "mcp_server_tool" USING btree ("mcp_server_id","tool_name");--> statement-breakpoint
ALTER TABLE "collection" DROP COLUMN "mcp_token_hash";--> statement-breakpoint
ALTER TABLE "collection" DROP COLUMN "mcp_token_preview";