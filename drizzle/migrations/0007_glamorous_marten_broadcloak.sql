CREATE TABLE "crawl_run_page" (
	"crawl_run_id" uuid NOT NULL,
	"url" text NOT NULL,
	"status" text NOT NULL,
	"http_status" integer,
	"error_message" text,
	"page_id" uuid,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "crawl_run_page_crawl_run_id_url_pk" PRIMARY KEY("crawl_run_id","url")
);
--> statement-breakpoint
ALTER TABLE "crawl_run_page" ADD CONSTRAINT "crawl_run_page_crawl_run_id_crawl_run_id_fk" FOREIGN KEY ("crawl_run_id") REFERENCES "public"."crawl_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crawl_run_page" ADD CONSTRAINT "crawl_run_page_page_id_page_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."page"("id") ON DELETE set null ON UPDATE no action;