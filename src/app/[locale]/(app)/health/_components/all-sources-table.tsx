"use client";

import { useMemo, useState } from "react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { Search } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { SourceStatusPill } from "@/app/[locale]/(app)/collections/[slug]/source-status-pill";
import type { NextRunInfo, SourceHealthEntry } from "@/lib/health/source-overview-types";
import { KIND_ICON } from "./source-kind-icon";

/** Searchable table over every source, attention-first, with freshness + cadence. */
export function AllSourcesTable({ entries }: { entries: SourceHealthEntry[] }) {
  const t = useTranslations("Health.allSources");
  const tKind = useTranslations("Health.kind");
  const tNext = useTranslations("Health.nextRun");
  const tLast = useTranslations("Health.lastSuccess");
  const format = useFormatter();
  const now = useNow();
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (e) => e.title.toLowerCase().includes(q) || e.collectionName.toLowerCase().includes(q),
    );
  }, [entries, query]);

  const nextRunLabel = (nr: NextRunInfo): string => {
    switch (nr.kind) {
      case "running":
        return tNext("running");
      case "paused":
        return tNext("paused");
      case "manual":
        return tNext("manual");
      case "continuous":
        return tNext("continuous");
      case "scheduled":
        return format.relativeTime(new Date(nr.at), now);
    }
  };

  return (
    <section className="grid gap-3">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("title")}</h2>
        <span className="text-muted-foreground text-[11px]">
          {query.trim()
            ? t("showingFiltered", { shown: filtered.length, total: entries.length })
            : t("showingAll", { count: entries.length })}
        </span>
      </div>

      <Card className="gap-0 overflow-hidden p-0">
        <div className="bg-surface-2 border-border-subtle border-b p-3">
          <div className="relative max-w-sm">
            <Search
              className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
              strokeWidth={1.75}
            />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("search")}
              className="pl-8"
              aria-label={t("search")}
            />
          </div>
        </div>

        {filtered.length === 0 ? (
          <p className="text-muted-foreground px-4 py-8 text-center text-[12px]">
            {entries.length === 0 ? t("empty") : t("noMatches")}
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="text-muted-foreground px-4 text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.source")}
                </TableHead>
                <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.status")}
                </TableHead>
                <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.lastSuccess")}
                </TableHead>
                <TableHead className="text-muted-foreground pr-4 text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.nextRun")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((e) => {
                const Icon = KIND_ICON[e.kind];
                return (
                  <TableRow key={`${e.kind}-${e.id}`}>
                    <TableCell className="px-4 py-2.5">
                      <div className="flex items-start gap-2.5">
                        <Icon
                          className="text-muted-foreground mt-0.5 size-4 shrink-0"
                          strokeWidth={1.75}
                        />
                        <div className="grid min-w-0 gap-0.5">
                          {e.href ? (
                            <Link
                              href={e.href}
                              className="text-foreground hover:text-brand truncate text-[13px] font-medium underline-offset-4 hover:underline"
                            >
                              {e.title}
                            </Link>
                          ) : (
                            <span className="text-foreground truncate text-[13px] font-medium">
                              {e.title}
                            </span>
                          )}
                          <span className="text-muted-foreground truncate font-mono text-[11px]">
                            {tKind(e.kind).toLowerCase()} · {e.collectionName}
                          </span>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="py-2.5">
                      <SourceStatusPill status={e.status} />
                    </TableCell>
                    <TableCell className="text-muted-foreground py-2.5 font-mono text-[12px]">
                      {e.lastSuccessAt
                        ? format.relativeTime(new Date(e.lastSuccessAt), now)
                        : tLast("never")}
                    </TableCell>
                    <TableCell className="text-muted-foreground py-2.5 pr-4 font-mono text-[12px]">
                      {nextRunLabel(e.nextRun)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>
    </section>
  );
}
