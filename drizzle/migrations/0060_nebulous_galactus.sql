CREATE TABLE "sitemap_url" (
	"crawl_source_id" uuid NOT NULL,
	"url" text NOT NULL,
	CONSTRAINT "sitemap_url_crawl_source_id_url_pk" PRIMARY KEY("crawl_source_id","url")
);
--> statement-breakpoint
ALTER TABLE "sitemap_url" ADD CONSTRAINT "sitemap_url_crawl_source_id_crawl_source_id_fk" FOREIGN KEY ("crawl_source_id") REFERENCES "public"."crawl_source"("id") ON DELETE cascade ON UPDATE no action;