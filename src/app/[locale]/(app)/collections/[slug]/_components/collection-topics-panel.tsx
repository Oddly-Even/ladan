import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { Shapes } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import type { SpaceTopicNode } from "@/lib/topics/queries";

/**
 * The space's topic map — the aggregate altitude between "list of sources"
 * and "N thousand documents". Topics are mined by the background worker
 * (clustered document vectors, helper-model labels); this panel renders the
 * drillable tree: topic → sub-topics → most-central documents.
 */
export async function CollectionTopicsPanel({
  topics,
  minedAt,
}: {
  topics: SpaceTopicNode[];
  minedAt: Date | null;
}) {
  const [t, fmt, locale] = await Promise.all([
    getTranslations("Collections.topics"),
    getFormatter(),
    getLocale(),
  ]);
  const label = (node: SpaceTopicNode) => (locale === "en" ? node.labelEn : node.labelSv);
  const now = new Date();
  const maxCount = Math.max(1, ...topics.map((topic) => topic.docCount));

  if (topics.length === 0) {
    return (
      <EmptyState
        icon={<Shapes className="size-5" strokeWidth={1.5} />}
        title={t("emptyTitle")}
        description={t("emptyDescription")}
      />
    );
  }

  return (
    <div className="grid gap-3">
      <p className="text-muted-foreground text-[12px]">
        {t("subtitle")}
        {minedAt ? ` · ${t("minedAt", { when: fmt.relativeTime(minedAt, now) })}` : null}
      </p>
      <div className="grid gap-2">
        {topics.map((topic) => (
          <Card key={topic.id} className="grid gap-2 px-4 py-3">
            <div className="grid gap-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <span className="text-foreground text-[13.5px] font-medium tracking-[-0.005em]">
                  {label(topic)}
                </span>
                <span className="text-muted-foreground font-mono text-[11.5px]">
                  {t("docCount", { count: topic.docCount })}
                  {topic.freshness
                    ? ` · ${t("freshness", { when: fmt.relativeTime(topic.freshness, now) })}`
                    : null}
                </span>
              </div>
              {/* Proportional weight bar — how much of the space this topic is. */}
              <div className="bg-surface-2 h-1 overflow-hidden rounded-full" aria-hidden>
                <div
                  className="bg-brand/50 h-full rounded-full"
                  style={{
                    width: `${Math.max(4, Math.round((topic.docCount / maxCount) * 100))}%`,
                  }}
                />
              </div>
            </div>

            {topic.children.length > 0 ? (
              <ul className="border-border-subtle grid gap-1.5 border-l pl-3">
                {topic.children.map((child) => (
                  <li key={child.id} className="grid gap-0.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                      <span className="text-foreground text-[12.5px]">{label(child)}</span>
                      <span className="text-muted-foreground font-mono text-[11px]">
                        {t("docCount", { count: child.docCount })}
                      </span>
                    </div>
                    <TopDocs docs={child.topDocs} />
                  </li>
                ))}
              </ul>
            ) : (
              <TopDocs docs={topic.topDocs} />
            )}
          </Card>
        ))}
      </div>
    </div>
  );
}

function TopDocs({ docs }: { docs: SpaceTopicNode["topDocs"] }) {
  if (docs.length === 0) return null;
  return (
    <ul className="grid gap-0.5">
      {docs.map((doc) => (
        <li key={doc.id} className="truncate text-[11.5px]">
          {doc.dataSourceId ? (
            <Link
              href={`/sources/${doc.dataSourceId}`}
              className="text-muted-foreground hover:text-foreground underline-offset-4 hover:underline"
            >
              {doc.title ?? doc.id}
            </Link>
          ) : (
            <span className="text-muted-foreground">{doc.title ?? doc.id}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
