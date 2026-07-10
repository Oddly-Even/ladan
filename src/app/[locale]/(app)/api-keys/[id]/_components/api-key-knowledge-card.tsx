import { Plus } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

/** How many ytor to list before collapsing into a "show all" link. */
const MAX_ROWS = 5;

export type KnowledgeCollection = {
  id: string;
  slug: string;
  name: string;
  sourceCount: number;
  fileCount: number;
  lastCrawlStartedAt: Date | null;
};

/**
 * The knowledge behind the grant — one row per kunskapsyta the ceiling reaches,
 * each linking to its collection page with content counts and a direct
 * "Lägg till källa" action (a deep link to the yta's Källor-tab, where the real
 * source editor lives). Sits ABOVE the connect plumbing on the Översikt tab so
 * the page answers "what does this grant serve?" before "how do I wire it up?".
 */
export async function ApiKeyKnowledgeCard({
  collections,
  unrestricted,
  totalCount,
}: {
  /** The covered collections (already ceiling-filtered; all of them when unrestricted). */
  collections: KnowledgeCollection[];
  /** Empty ceiling ⇒ the grant reaches every kunskapsyta. */
  unrestricted: boolean;
  /** Total number of collections in the instance. */
  totalCount: number;
}) {
  const [t, format] = await Promise.all([getTranslations("ApiKeys.knowledge"), getFormatter()]);
  const now = new Date();

  const sorted = [...collections].sort((a, b) => a.name.localeCompare(b.name, "sv"));
  const shown = sorted.slice(0, MAX_ROWS);
  const overflow = sorted.length - shown.length;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("subtitle")}</CardDescription>
        {unrestricted && totalCount > 0 ? (
          <CardAction>
            <Badge variant="soft">{t("unrestrictedBadge", { total: totalCount })}</Badge>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent>
        {sorted.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t("emptyTitle")}{" "}
            <Link href="/collections" className="text-brand hover:underline">
              {t("emptyLink")}
            </Link>
          </p>
        ) : (
          <ul className="divide-border-soft grid divide-y">
            {shown.map((c) => {
              const isEmpty = c.sourceCount + c.fileCount === 0;
              return (
                <li
                  key={c.id}
                  className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0">
                    <Link
                      href={`/collections/${c.slug}`}
                      className="text-brand text-sm font-medium hover:underline"
                    >
                      {c.name}
                    </Link>
                    <div className="text-muted-foreground text-[12px]">
                      {isEmpty
                        ? t("noSources")
                        : [
                            t("sources", { count: c.sourceCount }),
                            t("files", { count: c.fileCount }),
                            c.lastCrawlStartedAt
                              ? t("lastCrawl", {
                                  time: format.relativeTime(c.lastCrawlStartedAt, now),
                                })
                              : t("neverCrawled"),
                          ].join(" · ")}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant={isEmpty ? "default" : "outline"}
                    nativeButton={false}
                    render={
                      <Link
                        href={`/collections/${c.slug}?tab=crawls`}
                        // Several rows share the visible label; scope the
                        // accessible name per yta (contains the visible text,
                        // per WCAG 2.5.3).
                        aria-label={t("addSourceTo", { name: c.name })}
                      />
                    }
                  >
                    <Plus data-icon="inline-start" strokeWidth={1.5} aria-hidden />
                    {t("addSource")}
                  </Button>
                </li>
              );
            })}
            {overflow > 0 ? (
              <li className="pt-2.5">
                <Link
                  href="/collections"
                  className="text-brand text-sm font-medium hover:underline"
                >
                  {t("showAll", { count: sorted.length })}
                </Link>
              </li>
            ) : null}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
