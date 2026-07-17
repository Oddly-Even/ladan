"use client";

/**
 * The Åtkomst master panel — a persistent 292px list beside the detail pane.
 * Lives in the api-keys layout, so soft navigation between grants re-renders
 * only the detail segment: the panel's query text, loaded pages, and scroll
 * position all survive. Search/facets are client state fetched through the
 * read-only `listApiKeysPanelAction` (NOT `router.replace`, which would refire
 * the active detail page's whole RSC fetch tree on every keystroke); they are
 * mirrored into the URL with `history.replaceState` so filtered views stay
 * shareable and refresh-safe.
 */
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams, useSelectedLayoutSegment } from "next/navigation";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { Blocks, Grid3x3, Loader2, MessagesSquare, Search } from "lucide-react";

import { cn } from "@/lib/utils";
import { Link, useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { EneoIcon, OpenWebUiIcon } from "@/components/vendor-icons";
import { listApiKeysPanelAction } from "@/app/actions/api-key-panel";
import {
  FacetFilter,
  MoreFilters,
  type ListSelectFilter,
} from "../../_components/list-filter-controls";
import { API_KEY_PANEL_PAGE_SIZE, type ApiKeyPanelRow } from "./api-key-panel-row";
import { NewApiKeySplitButton } from "./new-api-key-split-button";
import type { CollectionOption } from "./scope-fields";

const FACET_NAMES = ["status", "service", "destination", "origin", "tag"] as const;

const DESTINATION_ICONS: Record<
  string,
  React.ComponentType<{ className?: string; strokeWidth?: number; "aria-hidden"?: boolean }>
> = {
  eneo: EneoIcon,
  openwebui: OpenWebUiIcon,
  chat: MessagesSquare,
};

/** Park rarely-used facets behind "Fler" once the 292px panel row gets crowded. */
const MAX_INLINE_FILTERS = 3;

/** Mirror the current search + facets into the URL without navigating. */
function mirrorToUrl(query: string, values: Record<string, string[]>) {
  const url = new URL(window.location.href);
  url.searchParams.delete("q");
  for (const name of FACET_NAMES) url.searchParams.delete(name);
  if (query.trim()) url.searchParams.set("q", query.trim());
  for (const name of FACET_NAMES) {
    for (const value of values[name] ?? []) url.searchParams.append(name, value);
  }
  window.history.replaceState(null, "", url.toString());
}

export function ApiKeysPanel({
  initialRows,
  initialTotal,
  origins,
  tagOptions,
  collections,
  destinationTypes,
  serviceOptions,
}: {
  initialRows: ApiKeyPanelRow[];
  initialTotal: number;
  origins: string[];
  tagOptions: { key: string; label: string }[];
  collections: CollectionOption[];
  /** Destination facet values present in this deployment (binding targetTypes + `chat`). */
  destinationTypes: string[];
  /** Services with at least one channel — the "Tjänst" facet's options. */
  serviceOptions: { id: string; name: string }[];
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  // The concrete `[id]` below the api-keys layout, or null on the index route —
  // selection derives from the URL, so back/forward stays correct for free.
  const selectedId = useSelectedLayoutSegment();
  const t = useTranslations("ApiKeys");
  const tScope = useTranslations("ApiKeys.scope");
  const tGroups = useTranslations("ApiKeys.groups");
  const tFilters = useTranslations("Filters");
  const tCommon = useTranslations("Common");
  const fmt = useFormatter();
  const now = useNow();

  // Deep links carry filters (`?q=&status=&origin=&tag=`) — adopt them as the
  // initial client state; a one-shot effect below refetches the filtered page.
  const [draftQuery, setDraftQuery] = useState(() => searchParams.get("q") ?? "");
  const [values, setValues] = useState<Record<string, string[]>>(() => ({
    status: searchParams
      .getAll("status")
      .filter((v) => v === "active" || v === "revoked")
      .slice(0, 1),
    service: searchParams.getAll("service").slice(0, 1),
    destination: searchParams.getAll("destination").slice(0, 1),
    origin: searchParams.getAll("origin"),
    tag: searchParams.getAll("tag"),
  }));
  const [rows, setRows] = useState(initialRows);
  const [total, setTotal] = useState(initialTotal);
  const [pending, setPending] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const isFiltered =
    draftQuery.trim() !== "" || FACET_NAMES.some((name) => (values[name] ?? []).length > 0);

  // Monotone request id: a stale response (slow search racing a newer one, or a
  // load-more racing a filter change) is dropped instead of applied.
  const requestRef = useRef(0);
  const appliedQueryRef = useRef(draftQuery.trim());

  const fetchPage = useCallback(
    async (
      query: string,
      nextValues: Record<string, string[]>,
      opts: { offset?: number; limit?: number; append?: boolean } = {},
    ) => {
      const id = ++requestRef.current;
      const append = opts.append ?? false;
      appliedQueryRef.current = query.trim();
      if (append) setLoadingMore(true);
      else setPending(true);
      try {
        const res = await listApiKeysPanelAction({
          query: query.trim() || undefined,
          status: nextValues.status?.[0],
          service: nextValues.service?.[0],
          destination: nextValues.destination?.[0],
          origins: nextValues.origin,
          tagKeys: nextValues.tag,
          offset: opts.offset ?? 0,
          limit: opts.limit,
        });
        if (requestRef.current !== id) return;
        setRows((prev) => (append ? [...prev, ...res.rows] : res.rows));
        setTotal(res.total);
      } finally {
        if (requestRef.current === id) {
          setPending(false);
          setLoadingMore(false);
        }
      }
    },
    [],
  );

  // Latest-closure refs so the debounce/one-shot effects below never re-arm on
  // every render (same pattern as ListFilterControls' applyRef).
  const fetchRef = useRef(fetchPage);
  const draftRef = useRef(draftQuery);
  const valuesRef = useRef(values);
  const rowCountRef = useRef(rows.length);
  useEffect(() => {
    fetchRef.current = fetchPage;
    draftRef.current = draftQuery;
    valuesRef.current = values;
    rowCountRef.current = rows.length;
  });

  // One-shot: a deep link arrived with filters, but the layout server-loaded
  // the UNFILTERED first page — refetch the filtered one after hydration.
  const initialFetchRef = useRef<boolean>(
    Boolean((searchParams.get("q") ?? "").trim()) ||
      FACET_NAMES.some((name) => searchParams.getAll(name).length > 0),
  );
  useEffect(() => {
    if (!initialFetchRef.current) return;
    initialFetchRef.current = false;
    void fetchRef.current(draftRef.current, valuesRef.current);
  }, []);

  // Debounced live search.
  useEffect(() => {
    if (draftQuery.trim() === appliedQueryRef.current) return;
    const id = setTimeout(() => {
      mirrorToUrl(draftQuery, valuesRef.current);
      void fetchRef.current(draftQuery, valuesRef.current);
    }, 300);
    return () => clearTimeout(id);
  }, [draftQuery]);

  // Resync when a mutation revalidates the layout and hands us fresh rows
  // (rename/revoke/create/delete all `revalidatePath("/api-keys")`). Unfiltered
  // single-page state adopts the new rows in place (render-phase "prop changed"
  // pattern); otherwise a silent refetch replaces the loaded window.
  const initialSig = `${JSON.stringify(initialRows)}|${initialTotal}`;
  const [appliedSig, setAppliedSig] = useState(initialSig);
  const [resyncTick, setResyncTick] = useState(0);
  if (initialSig !== appliedSig) {
    setAppliedSig(initialSig);
    if (!isFiltered && rows.length <= API_KEY_PANEL_PAGE_SIZE) {
      setRows(initialRows);
      setTotal(initialTotal);
    } else {
      setResyncTick((n) => n + 1);
    }
  }
  useEffect(() => {
    if (resyncTick === 0) return;
    void fetchRef.current(draftRef.current, valuesRef.current, {
      limit: Math.max(rowCountRef.current, API_KEY_PANEL_PAGE_SIZE),
    });
  }, [resyncTick]);

  // Keep the selected row in view on deep links and ↑/↓ navigation.
  const itemRefs = useRef(new Map<string, HTMLAnchorElement>());
  useEffect(() => {
    if (!selectedId) return;
    itemRefs.current.get(selectedId)?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  function originLabel(origin: string): string {
    switch (origin) {
      case "manual":
        return tGroups("manual");
      case "eneo":
        return tGroups("eneo");
      case "openwebui":
        return tGroups("openwebui");
      default:
        return origin;
    }
  }

  function onSelect(name: string, value: string) {
    const filter = filters.find((f) => f.name === name);
    const current = values[name] ?? [];
    const next = filter?.multiple
      ? current.includes(value)
        ? current.filter((v) => v !== value)
        : [...current, value]
      : value === "all"
        ? []
        : [value];
    const nextValues = { ...values, [name]: next };
    setValues(nextValues);
    mirrorToUrl(draftQuery, nextValues);
    void fetchPage(draftQuery, nextValues);
  }

  function onClearFacet(name: string) {
    const nextValues = { ...values, [name]: [] };
    setValues(nextValues);
    mirrorToUrl(draftQuery, nextValues);
    void fetchPage(draftQuery, nextValues);
  }

  // ↑/↓ moves the selection while focus is inside the list. Esc is deliberately
  // unhandled; Enter/Space are native (rows are real links).
  function onRowKeyDown(event: React.KeyboardEvent<HTMLAnchorElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (rows.length === 0) return;
    event.preventDefault();
    const index = rows.findIndex((r) => r.id === selectedId);
    const next =
      event.key === "ArrowDown"
        ? rows[Math.min(rows.length - 1, index + 1)]
        : rows[Math.max(0, index - 1)];
    if (!next || next.id === selectedId) return;
    itemRefs.current.get(next.id)?.focus();
    router.push(`/api-keys/${next.id}`);
  }

  function destinationLabel(dest: NonNullable<ApiKeyPanelRow["destination"]> | string): string {
    if (typeof dest === "string") {
      if (dest === "chat") return t("panel.destination.chat");
      if (dest === "eneo") return "Eneo";
      if (dest === "openwebui") return "OpenWebUI";
      return dest;
    }
    if (dest.type === "chat") return t("panel.destination.chat");
    return `${dest.type === "eneo" ? "Eneo" : "OpenWebUI"} · ${dest.label}`;
  }

  function metaLine(row: ApiKeyPanelRow): string {
    const scope =
      row.collectionCount === 0 && row.capabilityCount === null
        ? [tScope("fullAccess")]
        : [
            row.collectionCount === 0
              ? t("panel.allCollections")
              : tScope("collectionsCount", { count: row.collectionCount }),
            row.capabilityCount === null
              ? t("panel.allCapabilities")
              : tScope("capabilitiesCount", { count: row.capabilityCount }),
          ];
    const used = row.lastUsedAt
      ? fmt.relativeTime(new Date(row.lastUsedAt), now)
      : t("list.lastUsedNever");
    return [...(row.revoked ? [t("list.revoked")] : []), ...scope, used].join(" · ");
  }

  const filters: ListSelectFilter[] = [
    {
      name: "status",
      label: t("list.statusLabel"),
      value: values.status?.[0] ?? "all",
      options: [
        { value: "all", label: t("list.filterAll") },
        { value: "active", label: t("list.filterActive") },
        { value: "revoked", label: t("list.filterRevoked") },
      ],
    },
    ...(serviceOptions.length > 0
      ? [
          {
            name: "service",
            label: t("panel.service.label"),
            value: values.service?.[0] ?? "all",
            options: [
              { value: "all", label: t("list.filterAll") },
              ...serviceOptions.map((s) => ({ value: s.id, label: s.name })),
              { value: "none", label: t("panel.service.none") },
            ],
          },
        ]
      : []),
    ...(destinationTypes.length > 0
      ? [
          {
            name: "destination",
            label: t("panel.destination.label"),
            value: values.destination?.[0] ?? "all",
            options: [
              { value: "all", label: t("list.filterAll") },
              ...destinationTypes.map((type) => ({ value: type, label: destinationLabel(type) })),
              { value: "none", label: t("panel.destination.none") },
            ],
          },
        ]
      : []),
    ...(origins.length > 0
      ? [
          {
            name: "origin",
            label: t("list.originLabel"),
            multiple: true as const,
            values: values.origin ?? [],
            options: origins.map((o) => ({ value: o, label: originLabel(o) })),
          },
        ]
      : []),
    ...(tagOptions.length > 0
      ? [
          {
            name: "tag",
            label: t("list.tagLabel"),
            multiple: true as const,
            values: values.tag ?? [],
            options: tagOptions.map((o) => ({ value: o.key, label: o.label })),
          },
        ]
      : []),
  ];

  const isFacetActive = (filter: ListSelectFilter) => (values[filter.name] ?? []).length > 0;
  let visibleFilters = filters;
  let parkedFilters: ListSelectFilter[] = [];
  if (filters.length > MAX_INLINE_FILTERS) {
    const budget = MAX_INLINE_FILTERS - 1; // reserve one slot for the "Fler" chip
    const active = filters.filter(isFacetActive);
    const inactive = filters.filter((f) => !isFacetActive(f));
    const visibleInactive = inactive.slice(0, Math.max(0, budget - active.length));
    const keep = new Set([...active, ...visibleInactive].map((f) => f.name));
    visibleFilters = filters.filter((f) => keep.has(f.name));
    parkedFilters = filters.filter((f) => !keep.has(f.name));
  }

  const firstRowId = rows[0]?.id;
  const openWizard = searchParams.get("new") === "1";

  return (
    <aside
      aria-label={t("page.title")}
      className="border-border-subtle flex w-[292px] shrink-0 flex-col overflow-hidden border-r"
    >
      <div className="grid shrink-0 gap-2.5 px-3 pt-4 pb-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex min-w-0 items-baseline gap-2 text-[15px] font-semibold tracking-[-0.01em]">
            <span className="truncate">{t("page.title")}</span>
            <span className="text-muted-foreground font-mono text-[11.5px] font-normal">
              {total}
            </span>
          </h2>
          <span className="flex items-center gap-1">
            <Link
              href="/api-keys/matrix"
              aria-label={t("matrix.openLink")}
              title={t("matrix.openLink")}
              className="text-muted-foreground hover:text-foreground hover:bg-surface-2 inline-flex size-7 items-center justify-center rounded-md transition-colors"
            >
              <Grid3x3 className="size-3.5" strokeWidth={1.75} aria-hidden />
            </Link>
            <NewApiKeySplitButton collections={collections} initialOpen={openWizard} compact />
          </span>
        </div>

        <div className="border-border bg-card focus-within:border-brand focus-within:ring-brand-ring flex h-7 items-center gap-2 rounded-md border px-2 transition-colors focus-within:ring-[3px]">
          {pending ? (
            <Loader2
              aria-hidden
              className="text-muted-foreground pointer-events-none size-3.5 shrink-0 animate-spin"
            />
          ) : (
            <Search
              aria-hidden
              className="text-muted-foreground pointer-events-none size-3.5 shrink-0"
            />
          )}
          <Input
            name="q"
            aria-label={t("list.searchLabel")}
            aria-busy={pending}
            value={draftQuery}
            onChange={(event) => setDraftQuery(event.currentTarget.value)}
            placeholder={t("list.searchPlaceholder")}
            className="text-foreground placeholder:text-faint h-auto border-0 bg-transparent p-0 text-[12.5px] focus-visible:border-0 focus-visible:ring-0 md:text-[12.5px]"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {visibleFilters.map((filter) => (
            <FacetFilter
              key={filter.name}
              filter={filter}
              selected={values[filter.name] ?? []}
              onSelect={onSelect}
              onClear={onClearFacet}
              clearLabel={tFilters("clearOne", { label: filter.label })}
              searchPlaceholder={tCommon("filterSearchPlaceholder")}
              emptyLabel={tCommon("noMatches")}
            />
          ))}
          {parkedFilters.length > 0 ? (
            <MoreFilters
              filters={parkedFilters}
              values={values}
              onSelect={onSelect}
              label={tFilters("more")}
              searchPlaceholder={tCommon("filterSearchPlaceholder")}
              emptyLabel={tCommon("noMatches")}
            />
          ) : null}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-1.5 pb-3">
        {rows.length === 0 && !pending ? (
          // Zero grants overall never reaches here — the layout swaps the whole
          // master–detail for the first-delivery explainer — so an empty list
          // is always a filter miss.
          <EmptyState size="sm" title={t("list.noMatches")} />
        ) : (
          rows.map((row, index) => {
            const selected = row.id === selectedId;
            const isFirstOfGroup = index === 0 || rows[index - 1]?.groupKey !== row.groupKey;
            return (
              <Fragment key={row.id}>
                {isFirstOfGroup ? (
                  <div
                    className={cn(
                      "flex items-baseline gap-1.5 px-2.5 pb-1 font-mono text-[10.5px] font-medium tracking-[0.07em] uppercase",
                      index === 0 ? "pt-1" : "pt-4",
                    )}
                  >
                    <span className="text-muted-foreground truncate">
                      {row.groupKey ?? tGroups("ungrouped")}
                    </span>
                    <span className="text-faint">{row.groupSize}</span>
                  </div>
                ) : null}
                <Link
                  href={`/api-keys/${row.id}`}
                  prefetch={false}
                  ref={(el) => {
                    if (el) itemRefs.current.set(row.id, el);
                    else itemRefs.current.delete(row.id);
                  }}
                  tabIndex={row.id === (selectedId ?? firstRowId) ? 0 : -1}
                  aria-current={selected ? "page" : undefined}
                  onKeyDown={onRowKeyDown}
                  className={cn(
                    "flex min-h-[46px] flex-col justify-center gap-[3px] rounded-md px-2.5 py-[6px] outline-none",
                    "focus-visible:ring-brand-ring focus-visible:ring-[3px] focus-visible:ring-inset",
                    selected
                      ? "bg-card ring-border-strong ring-1 ring-inset"
                      : "hover:bg-surface-2",
                  )}
                >
                  <span className="flex items-center gap-2">
                    <span
                      aria-hidden
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        row.revoked ? "bg-faint" : "bg-success",
                      )}
                    />
                    <span className="text-foreground min-w-0 flex-1 truncate text-[13px] leading-tight font-semibold">
                      {row.name}
                    </span>
                    <span className="text-faint shrink-0 font-mono text-[11px]">
                      {t("list.preview", { token: row.tokenPreview })}
                    </span>
                  </span>
                  {row.service ? (
                    <span className="text-brand-strong flex items-center gap-1 pl-3.5 text-[11px] leading-tight">
                      <Blocks aria-hidden className="size-3 shrink-0" strokeWidth={1.75} />
                      <span className="truncate">
                        {row.service.name}
                        {row.service.archived ? ` ${t("panel.service.archived")}` : null}
                      </span>
                    </span>
                  ) : null}
                  {row.destination ? (
                    <span className="text-muted-foreground flex items-center gap-1 pl-3.5 text-[11px] leading-tight">
                      {(() => {
                        const Icon = DESTINATION_ICONS[row.destination.type];
                        return Icon ? (
                          <Icon aria-hidden className="size-3 shrink-0" strokeWidth={1.75} />
                        ) : null;
                      })()}
                      <span className="truncate">{destinationLabel(row.destination)}</span>
                    </span>
                  ) : null}
                  <span className="text-muted-foreground truncate pl-3.5 text-[11.5px] leading-tight">
                    {metaLine(row)}
                  </span>
                </Link>
              </Fragment>
            );
          })
        )}

        {rows.length < total ? (
          <div className="px-1 pt-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-full"
              disabled={loadingMore}
              onClick={() =>
                void fetchPage(draftQuery, values, { offset: rows.length, append: true })
              }
            >
              {loadingMore ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
              {t("panel.loadMore", { count: total - rows.length })}
            </Button>
          </div>
        ) : null}
      </div>
    </aside>
  );
}
