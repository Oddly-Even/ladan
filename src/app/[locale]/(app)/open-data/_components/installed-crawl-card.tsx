import { getTranslations } from "next-intl/server";
import { ArrowUpRight, Globe, Landmark, Rss } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Link } from "@/i18n/navigation";

/**
 * One installed crawl-backed catalog source (feed/crawl preset or e-service
 * portal) on the /open-data page. Read-only summary — management (runs,
 * settings, pause) lives on the source detail page it links to.
 */
export async function InstalledCrawlCard({
  sourceId,
  label,
  url,
  crawlType,
  paused,
  collections,
}: {
  sourceId: string;
  label: string;
  url: string;
  crawlType: string;
  paused: boolean;
  collections: { slug: string; name: string }[];
}) {
  const t = await getTranslations("OpenData.installed");
  const Icon = crawlType === "open_eplatform" ? Landmark : crawlType === "feed" ? Rss : Globe;
  const kindLabel =
    crawlType === "open_eplatform"
      ? t("kind.eservice")
      : crawlType === "feed"
        ? t("kind.feed")
        : t("kind.crawl");

  return (
    <Card className="grid gap-2 px-4 py-3">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <Link
            href={`/crawls/${sourceId}`}
            className="hover:text-brand text-sm font-medium underline-offset-4 hover:underline"
          >
            {label}
          </Link>
          <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 truncate font-mono text-[11px]">
            <span className="truncate">{url}</span>
            {collections[0] ? (
              <>
                <span aria-hidden>·</span>
                <Link
                  href={`/collections/${collections[0].slug}`}
                  className="hover:text-foreground underline-offset-4 hover:underline"
                >
                  {collections[0].name}
                </Link>
              </>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {paused ? <Badge variant="outline">{t("paused")}</Badge> : null}
          <Badge variant="soft" className="gap-1">
            <Icon className="size-3" strokeWidth={1.75} />
            {kindLabel}
          </Badge>
          <Link
            href={`/crawls/${sourceId}`}
            aria-label={t("openSourceAria", { name: label })}
            className="text-muted-foreground hover:text-foreground"
          >
            <ArrowUpRight className="size-4" strokeWidth={1.75} />
          </Link>
        </div>
      </div>
    </Card>
  );
}
