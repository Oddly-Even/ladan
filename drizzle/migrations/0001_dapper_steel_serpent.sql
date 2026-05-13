ALTER TABLE "crawl_run" DROP CONSTRAINT "crawl_run_crawl_source_id_crawl_source_id_fk";
--> statement-breakpoint
ALTER TABLE "page" DROP CONSTRAINT "page_source_crawl_source_id_crawl_source_id_fk";
--> statement-breakpoint
ALTER TABLE "crawl_run" ADD CONSTRAINT "crawl_run_crawl_source_id_crawl_source_id_fk" FOREIGN KEY ("crawl_source_id") REFERENCES "public"."crawl_source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page" ADD CONSTRAINT "page_source_crawl_source_id_crawl_source_id_fk" FOREIGN KEY ("source_crawl_source_id") REFERENCES "public"."crawl_source"("id") ON DELETE cascade ON UPDATE no action;