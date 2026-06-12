CREATE TABLE "dcat_change" (
	"id" bigserial NOT NULL,
	"entity_kind" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"data_source_id" uuid,
	"op" text NOT NULL,
	"path" text[] NOT NULL,
	"payload_hash" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dcat_change_entity_kind_entity_id_pk" PRIMARY KEY("entity_kind","entity_id")
);
--> statement-breakpoint
ALTER TABLE "crawl_source" ADD COLUMN "http_auth_bearer_encrypted" "bytea";--> statement-breakpoint
ALTER TABLE "crawl_source" ADD COLUMN "dcat_state" jsonb;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN "dcat" jsonb;--> statement-breakpoint
CREATE INDEX "dcat_change_collection_at_idx" ON "dcat_change" USING btree ("collection_id","at");