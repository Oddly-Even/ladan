"use client";

import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";

export type CrawlKind = "crawl" | "sitemap" | "feed" | "open_eplatform";

/**
 * Small badge showing how a source is indexed (generic crawl, sitemap,
 * RSS feed, Open ePlatform). Shared by the crawls list and the source
 * detail header so an RSS source reads differently from a generic crawl
 * at a glance. Label text is translated; the `crawlType` enum value is the
 * i18n key under `Sources.crawlKind.*`.
 */
export function SourceKindBadge({ crawlType }: { crawlType: CrawlKind }) {
  const t = useTranslations("Sources.crawlKind");
  return (
    <Badge variant="outline" className="text-muted-foreground font-mono text-[10px] font-medium">
      {t(crawlType)}
    </Badge>
  );
}
