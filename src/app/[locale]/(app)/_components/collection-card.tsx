import { getFormatter, getTranslations, getNow } from "next-intl/server";
import { AlertTriangle, ArrowRight } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { CollectionWithStats } from "@/lib/providers/collections";
import { ResourceTagBadges } from "./resource-tag-badges";

/**
 * Wide single-column collection row used on the Collections home page.
 *
 *  ┌────────────────────────────────────────────────────────────────┐
 *  │  My website                                        → │   name + arrow-on-hover
 *  │  my-website · text-embedding-3-small · 1536d             │   identity (mono)
 *  │  ●  12 sources    Last crawl 2h ago    Created 14 May          │   status + metadata
 *  └────────────────────────────────────────────────────────────────┘
 *
 * Server-rendered, so date formatting locks to the request's `now()`; pages
 * re-render on revalidation. ICU plurals + relative-time live in the
 * `Collections.card.*` namespace.
 */
export async function CollectionCard({
  collection,
  needAttention = 0,
  mcpServerCount = 0,
}: {
  collection: CollectionWithStats;
  needAttention?: number;
  mcpServerCount?: number;
}) {
  const { name, slug, modelName, dim, sourceCount, fileCount, lastCrawlStartedAt, createdAt } =
    collection;
  const status = computeStatus(sourceCount + fileCount, lastCrawlStartedAt);
  const [t, format, now] = await Promise.all([
    getTranslations("Collections.card"),
    getFormatter(),
    getNow(),
  ]);

  const shortDate = (d: Date) => format.dateTime(d, { day: "numeric", month: "short" });

  return (
    <Link href={`/collections/${slug}`} className="block">
      <Card interactive className="px-5 py-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <span className="text-foreground truncate font-medium tracking-[-0.005em]">{name}</span>
            {needAttention > 0 ? (
              <Badge variant="warning" className="gap-1">
                <AlertTriangle className="size-3" strokeWidth={1.75} />
                <span>{t("attention", { count: needAttention })}</span>
              </Badge>
            ) : null}
            <ResourceTagBadges tags={collection.tags} />
          </div>
          <ArrowRight
            aria-hidden
            className="text-muted-foreground size-4 opacity-0 transition-opacity duration-150 group-hover/card:opacity-100"
            strokeWidth={1.75}
          />
        </div>
        <div className="text-muted-foreground -mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px]">
          <span>{slug}</span>
          {modelName ? (
            <>
              <span aria-hidden>·</span>
              <span>{modelName}</span>
            </>
          ) : null}
          {dim ? (
            <>
              <span aria-hidden>·</span>
              <span>{dim}d</span>
            </>
          ) : null}
        </div>
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px]">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className={cn("size-1.5 rounded-full", statusDotClass(status))} />
            <span>{t("content", { count: sourceCount + fileCount })}</span>
          </span>
          <span>{t("sources", { count: sourceCount })}</span>
          {fileCount > 0 ? <span>{t("files", { count: fileCount })}</span> : null}
          <span>{t("mcpEndpoints", { count: mcpServerCount })}</span>
          <span>
            {lastCrawlStartedAt
              ? t("lastCrawl", { when: format.relativeTime(new Date(lastCrawlStartedAt), now) })
              : t("neverCrawled")}
          </span>
          <span>{t("created", { when: shortDate(new Date(createdAt)) })}</span>
        </div>
      </Card>
    </Link>
  );
}

type Status = "active" | "stale" | "empty";

function computeStatus(sourceCount: number, lastCrawl: Date | null): Status {
  if (sourceCount === 0) return "empty";
  if (!lastCrawl) return "stale";
  const ageMs = Date.now() - new Date(lastCrawl).getTime();
  return ageMs < 24 * 60 * 60 * 1000 ? "active" : "stale";
}

function statusDotClass(status: Status): string {
  switch (status) {
    case "active":
      return "bg-brand";
    case "stale":
      return "bg-warning";
    case "empty":
      return "bg-muted-foreground/40";
  }
}
