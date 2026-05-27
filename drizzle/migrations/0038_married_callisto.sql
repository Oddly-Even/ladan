CREATE TABLE "page_platform" (
	"page_id" uuid NOT NULL,
	"detector_id" text NOT NULL,
	"confidence" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "page_platform_page_id_detector_id_pk" PRIMARY KEY("page_id","detector_id")
);
--> statement-breakpoint
ALTER TABLE "page_platform" ADD CONSTRAINT "page_platform_page_id_page_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."page"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "page_platform_detector_id_idx" ON "page_platform" USING btree ("detector_id");