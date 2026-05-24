ALTER TABLE "crawl_source" ADD CONSTRAINT "crawl_source_url_unique" UNIQUE("url");
--> statement-breakpoint
CREATE INDEX "page_url_prefix_idx" ON "page" USING btree ("url" text_pattern_ops);