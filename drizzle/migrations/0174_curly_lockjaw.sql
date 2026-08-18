CREATE TABLE "task" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"subject_ref" text NOT NULL,
	"mcp_server_id" uuid,
	"api_key_id" uuid,
	"principal_key" text,
	"workspace_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ttl_expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "task_kind_subject_uq" ON "task" USING btree ("kind","subject_ref");--> statement-breakpoint
CREATE INDEX "task_ttl_idx" ON "task" USING btree ("ttl_expires_at");