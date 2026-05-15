import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { CollectionWithStats } from "@/lib/providers/collections";

/**
 * Wide single-column collection row used on the Collections home page.
 *
 *  ┌────────────────────────────────────────────────────────────────┐
 *  │  Sundsvall public web                                        → │   name + arrow-on-hover
 *  │  sundsvall-public · text-embedding-3-small · 1536d             │   identity (mono)
 *  │  ●  12 sources    Last crawl 2h ago    Created 14 May          │   status + metadata
 *  └────────────────────────────────────────────────────────────────┘
 */
export function CollectionCard({ collection }: { collection: CollectionWithStats }) {
  const {
    name,
    slug,
    modelName,
    modelId,
    dim,
    sourceCount,
    fileCount,
    lastCrawlStartedAt,
    createdAt,
  } = collection;
  const status = computeStatus(sourceCount + fileCount, lastCrawlStartedAt);

  return (
    <Link href={`/collections/${slug}`} className="block">
      <Card interactive className="px-5 py-4">
        <div className="flex items-center justify-between gap-3">
          <div className="text-foreground font-medium tracking-[-0.005em]">{name}</div>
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
              <span>{modelId ?? modelName}</span>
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
            <span>
              {sourceCount} {sourceCount === 1 ? "source" : "sources"}
            </span>
          </span>
          {fileCount > 0 ? (
            <span>
              {fileCount} {fileCount === 1 ? "file" : "files"}
            </span>
          ) : null}
          <span>
            {lastCrawlStartedAt
              ? `Last crawl ${formatRelative(lastCrawlStartedAt)}`
              : "Never crawled"}
          </span>
          <span>Created {formatShortDate(createdAt)}</span>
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

function formatRelative(date: Date): string {
  const ms = Date.now() - new Date(date).getTime();
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  return formatShortDate(date);
}

function formatShortDate(date: Date): string {
  return new Date(date).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
