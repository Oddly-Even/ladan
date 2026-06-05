CREATE TABLE "api_key_collection" (
	"api_key_id" uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	CONSTRAINT "api_key_collection_api_key_id_collection_id_pk" PRIMARY KEY("api_key_id","collection_id")
);
--> statement-breakpoint
ALTER TABLE "api_key" ADD COLUMN "capability_scope" jsonb;--> statement-breakpoint
ALTER TABLE "api_key_collection" ADD CONSTRAINT "api_key_collection_api_key_id_api_key_id_fk" FOREIGN KEY ("api_key_id") REFERENCES "public"."api_key"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_key_collection" ADD CONSTRAINT "api_key_collection_collection_id_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collection"("id") ON DELETE cascade ON UPDATE no action;