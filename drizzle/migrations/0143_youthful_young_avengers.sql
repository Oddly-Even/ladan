CREATE TABLE "service" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"purpose" text NOT NULL,
	"audience" text,
	"owner_user_id" uuid,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "service_channel" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"service_id" uuid NOT NULL,
	"api_key_id" uuid NOT NULL,
	"label" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "service_collection" (
	"service_id" uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"role" text DEFAULT 'supporting' NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "service_collection_service_id_collection_id_pk" PRIMARY KEY("service_id","collection_id")
);
--> statement-breakpoint
ALTER TABLE "service" ADD CONSTRAINT "service_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_channel" ADD CONSTRAINT "service_channel_service_id_service_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."service"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_channel" ADD CONSTRAINT "service_channel_api_key_id_api_key_id_fk" FOREIGN KEY ("api_key_id") REFERENCES "public"."api_key"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_collection" ADD CONSTRAINT "service_collection_service_id_service_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."service"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_collection" ADD CONSTRAINT "service_collection_collection_id_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "service_channel_api_key_uq" ON "service_channel" USING btree ("api_key_id");--> statement-breakpoint
CREATE INDEX "service_channel_service_idx" ON "service_channel" USING btree ("service_id");--> statement-breakpoint
CREATE UNIQUE INDEX "service_collection_primary_uq" ON "service_collection" USING btree ("service_id") WHERE role = 'primary';