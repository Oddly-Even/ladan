import { useTranslations } from "next-intl";

import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import type { SourceViewCounts } from "@/lib/sources/view-counts";

export type SourceView = "all" | "web" | "push" | "upload" | "curated" | "dataset";

const VIEWS: { value: SourceView; href: string }[] = [
  { value: "all", href: "/sources" },
  { value: "web", href: "/crawls" },
  { value: "push", href: "/sources/push" },
  // Uploads have no spoke page (files live inside their collection) — the view
  // is the consolidated list pre-filtered, so every kind has a tab and the
  // per-view counts account for the whole "Alla" total.
  { value: "upload", href: "/sources?kind=manual_upload" },
  { value: "curated", href: "/sources/curated" },
  { value: "dataset", href: "/open-data" },
];

/**
 * Persistent lateral navigation between the consolidated /sources page and the
 * per-kind spoke pages (webb, push, kurerade, öppna data). Cross-pathname
 * links, so this is not `ListTabs` (URL-param tabs) — but it mirrors its line-tab
 * styling so the two read as one family.
 */
export function SourceViewSwitcher({
  active,
  counts,
  className,
}: {
  active: SourceView;
  counts: SourceViewCounts;
  className?: string;
}) {
  const t = useTranslations("Sources.views");
  return (
    <nav
      aria-label={t("label")}
      className={cn("inline-flex h-8 w-fit items-center gap-1", className)}
    >
      {VIEWS.map((view) => {
        const isActive = view.value === active;
        return (
          <Link
            key={view.value}
            href={view.href}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "focus-visible:ring-ring/50 relative inline-flex h-full items-center gap-1.5 rounded-md border border-transparent px-2 text-sm font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-[3px]",
              "after:bg-foreground after:absolute after:inset-x-0 after:bottom-[-5px] after:h-0.5 after:opacity-0 after:transition-opacity",
              isActive
                ? "text-foreground after:opacity-100"
                : "text-foreground/60 hover:text-foreground",
            )}
          >
            {t(view.value)}
            <span className="text-muted-foreground text-[11px] tabular-nums">
              {counts[view.value]}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}
