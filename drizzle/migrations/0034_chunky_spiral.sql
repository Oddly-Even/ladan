CREATE TABLE "source_page" (
	"crawl_source_id" uuid NOT NULL,
	"page_id" uuid NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_run_id" uuid,
	CONSTRAINT "source_page_crawl_source_id_page_id_pk" PRIMARY KEY("crawl_source_id","page_id")
);
--> statement-breakpoint
ALTER TABLE "page" DROP CONSTRAINT "page_source_crawl_source_id_crawl_source_id_fk";
--> statement-breakpoint
ALTER TABLE "source_page" ADD CONSTRAINT "source_page_crawl_source_id_crawl_source_id_fk" FOREIGN KEY ("crawl_source_id") REFERENCES "public"."crawl_source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_page" ADD CONSTRAINT "source_page_page_id_page_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."page"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_page" ADD CONSTRAINT "source_page_last_seen_run_id_crawl_run_id_fk" FOREIGN KEY ("last_seen_run_id") REFERENCES "public"."crawl_run"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "source_page_page_id_idx" ON "source_page" USING btree ("page_id");--> statement-breakpoint
CREATE INDEX "source_page_source_last_seen_idx" ON "source_page" USING btree ("crawl_source_id","last_seen_at");--> statement-breakpoint
CREATE UNIQUE INDEX "crawl_run_one_active_per_source" ON "crawl_run" USING btree ("crawl_source_id") WHERE "crawl_run"."status" IN ('queued', 'running');--> statement-breakpoint
INSERT INTO "source_page" ("crawl_source_id", "page_id", "first_seen_at", "last_seen_at", "last_seen_run_id")
SELECT
	"source_crawl_source_id",
	"id",
	"fetched_at",
	"fetched_at",
	NULL
FROM "page"
ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE "page" DROP COLUMN "source_crawl_source_id";
