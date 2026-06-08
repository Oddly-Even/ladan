"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronRight, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { listApiKeysInGroupAction } from "@/app/actions/api-keys";
import type { ApiKeyListFilter } from "@/lib/auth/api-keys";
import { ApiKeyCards } from "./api-keys-browser";
import type { ApiKeyListRow } from "./api-key-row";

/** A group header the server already resolved to a display label + size. */
export type ApiKeyGroupHeader = { key: string | null; label: string; count: number };

const IN_GROUP_PAGE_SIZE = 25;

/**
 * Single-level collapsible group list. Each named group renders collapsed with
 * its count; on first expand it lazily fetches its grants via a server action
 * (paged, with a "load more"), so the page only ever loads the group headers up
 * front — comfortable even with thousands of grants across many groups. The
 * ungrouped bucket (`key === null`) has no meaningful header, so it renders flat
 * (cards directly, same lazy paging) instead of behind a collapsible.
 */
export function ApiKeyGroupList({
  groups,
  by,
  filter,
}: {
  groups: ApiKeyGroupHeader[];
  by: "group" | "origin";
  filter: ApiKeyListFilter;
}) {
  // Re-key the lazy loaders on the active filter so a search/facet change
  // remounts them and re-fetches — otherwise their first-load `rows` state
  // survives the server re-render and keeps showing pre-filter grants.
  const filterKey = JSON.stringify(filter);
  return (
    <div className="grid gap-2">
      {groups.map((group) =>
        group.key === null ? (
          <UngroupedRows key={`ungrouped:${filterKey}`} group={group} by={by} filter={filter} />
        ) : (
          <GroupRow key={`${group.key}:${filterKey}`} group={group} by={by} filter={filter} />
        ),
      )}
    </div>
  );
}

/** Lazy-paged loader for a single group's grants, shared by both renderers. */
function useGroupRows(group: ApiKeyGroupHeader, by: "group" | "origin", filter: ApiKeyListFilter) {
  const [rows, setRows] = useState<ApiKeyListRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  // Guard against concurrent loads. The auto-load effect below fires twice under
  // React StrictMode (dev), and both runs see the initial `loading=false`, so a
  // state flag can't dedupe them — a ref set synchronously can. Append also
  // dedupes by id as a belt-and-suspenders against any racing page.
  const inFlight = useRef(false);

  async function loadMore() {
    if (inFlight.current) return;
    inFlight.current = true;
    setLoading(true);
    try {
      const res = await listApiKeysInGroupAction({
        by,
        groupKey: group.key,
        filter,
        page: { offset: rows?.length ?? 0, limit: IN_GROUP_PAGE_SIZE },
      });
      setRows((prev) => {
        const seen = new Set((prev ?? []).map((r) => r.id));
        return [...(prev ?? []), ...res.rows.filter((r) => !seen.has(r.id))];
      });
      setTotal(res.total);
    } finally {
      setLoading(false);
      inFlight.current = false;
    }
  }

  return { rows, total, loading, loadMore };
}

/**
 * The ungrouped bucket has no real label, so it renders flat: cards appear
 * directly (auto-loaded on mount) with the same "load more" paging and no
 * collapsible chrome.
 */
function UngroupedRows({
  group,
  by,
  filter,
}: {
  group: ApiKeyGroupHeader;
  by: "group" | "origin";
  filter: ApiKeyListFilter;
}) {
  const t = useTranslations("ApiKeys.groups");
  const { rows, total, loading, loadMore } = useGroupRows(group, by, filter);

  useEffect(() => {
    if (rows === null && !loading) void loadMore();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (rows === null) {
    return (
      <div className="text-muted-foreground flex items-center gap-2 px-1 py-2 text-[12px]">
        <Loader2 className="size-3.5 animate-spin" aria-hidden />
        {t("loading")}
      </div>
    );
  }

  return (
    <div className="grid gap-3">
      <ApiKeyCards keys={rows} />
      {rows.length < total ? (
        <div className="flex justify-center">
          <Button variant="outline" size="sm" onClick={loadMore} disabled={loading}>
            {loading ? t("loading") : t("loadMore", { count: total - rows.length })}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function GroupRow({
  group,
  by,
  filter,
}: {
  group: ApiKeyGroupHeader;
  by: "group" | "origin";
  filter: ApiKeyListFilter;
}) {
  const t = useTranslations("ApiKeys.groups");
  const [open, setOpen] = useState(false);
  const { rows, total, loading, loadMore } = useGroupRows(group, by, filter);

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next && rows === null && !loading) void loadMore();
  }

  return (
    <Collapsible
      open={open}
      onOpenChange={onOpenChange}
      className="border-border-subtle bg-card rounded-lg border"
    >
      <CollapsibleTrigger
        render={
          <button
            type="button"
            className="group hover:bg-muted/40 flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left"
          >
            <ChevronRight
              className="text-muted-foreground size-4 shrink-0 transition-transform group-data-[panel-open]:rotate-90"
              aria-hidden
            />
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{group.label}</span>
            <Badge variant="soft" className="font-mono text-[11px]">
              {group.count}
            </Badge>
          </button>
        }
      />
      <CollapsibleContent>
        <div className="border-border-subtle border-t p-3">
          {rows === null ? (
            <div className="text-muted-foreground flex items-center gap-2 px-1 py-2 text-[12px]">
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
              {t("loading")}
            </div>
          ) : (
            <>
              <ApiKeyCards keys={rows} />
              {rows.length < total ? (
                <div className="mt-3 flex justify-center">
                  <Button variant="outline" size="sm" onClick={loadMore} disabled={loading}>
                    {loading ? t("loading") : t("loadMore", { count: total - rows.length })}
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
