"use client";

import { Database, Globe, Landmark, type LucideIcon, Map, Rss } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";

export type CrawlKind = "crawl" | "sitemap" | "feed" | "open_eplatform" | "dcat";

// Per-kind icon + tint so an RSS source reads differently from a generic crawl
// at a glance. The tints are dedicated categorical tokens (see `--kind-*` in
// globals.css), kept outside the status palette so the kind badge never reads
// as a status next to the green/amber/red run pill beside it.
const KIND_DISPLAY: Record<CrawlKind, { icon: LucideIcon; className: string }> = {
  crawl: { icon: Globe, className: "text-kind-web bg-kind-web-muted" },
  sitemap: { icon: Map, className: "text-kind-sitemap bg-kind-sitemap-muted" },
  feed: { icon: Rss, className: "text-kind-feed bg-kind-feed-muted" },
  open_eplatform: { icon: Landmark, className: "text-kind-eplatform bg-kind-eplatform-muted" },
  dcat: { icon: Database, className: "text-kind-feed bg-kind-feed-muted" },
};

/**
 * Small badge showing how a source is indexed (generic crawl, sitemap,
 * RSS feed, Open ePlatform), shown on the crawls list and the source detail
 * header. Each kind has its own icon + color. Label text is translated; the
 * `crawlType` enum value is the i18n key under `Sources.crawlKind.*`.
 */
export function SourceKindBadge({ crawlType }: { crawlType: CrawlKind }) {
  const t = useTranslations("Sources.crawlKind");
  const { icon: Icon, className } = KIND_DISPLAY[crawlType];
  return (
    <Badge className={`border-transparent font-medium ${className}`}>
      <Icon data-icon="inline-start" aria-hidden />
      {t(crawlType)}
    </Badge>
  );
}
