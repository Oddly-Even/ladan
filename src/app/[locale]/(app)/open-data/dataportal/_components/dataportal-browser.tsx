"use client";

import { useEffect, useRef, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";
import { ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from "lucide-react";

import {
  dataportalDatasetDetailsAction,
  dataportalOrganisationNamesAction,
  dataportalSearchAction,
  installCatalogSourceAction,
} from "@/app/actions/sources";
import { useRouter, Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FormDialog } from "@/components/ui/form-dialog";
import { InputGroup, InputGroupInput } from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  useComboboxAnchor,
} from "@/components/ui/combobox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ACCESS_RIGHT_IRIS,
  HVD_CATEGORY_IRIS,
  dataportalDetailUrl,
  type DataportalFacetValue,
  type DataportalHit,
  type DataportalSearchResult,
} from "@/lib/dcat/registry/types";
import type { DcatDatasetMetadata } from "@/lib/dcat/consumer/types";
import type { DataportalProperty } from "@/lib/dcat/registry/client";

type HitDetailState =
  | { status: "loading" }
  | { status: "error" }
  | {
      status: "ready";
      metadata: Omit<DcatDatasetMetadata, "entityNt">;
      properties: DataportalProperty[];
      /** A series' member datasets (dcat:inSeries); undefined for non-series. */
      members?: DataportalHit[];
    };

export type InstalledDataset = {
  sourceId: string;
  paused: boolean;
  collection: { slug: string; name: string } | null;
};

const SEARCH_DEBOUNCE_MS = 300;
const PAGE_SIZE = 20;
/** Sentinel for the install dialog's auto-mint space option. */
const AUTO_SPACE = "__auto__";

/** Known license IRIs → universal short labels (not translated). */
const LICENSE_LABELS: Record<string, string> = {
  "http://creativecommons.org/publicdomain/zero/1.0/": "CC0 1.0",
  "http://creativecommons.org/licenses/by/4.0/": "CC BY 4.0",
  "http://creativecommons.org/licenses/by-sa/4.0/": "CC BY-SA 4.0",
  "http://creativecommons.org/licenses/by-nc/4.0/": "CC BY-NC 4.0",
  "http://creativecommons.org/licenses/by-nc-sa/4.0/": "CC BY-NC-SA 4.0",
  "http://creativecommons.org/licenses/by-nd/4.0/": "CC BY-ND 4.0",
  "http://creativecommons.org/licenses/by-nc-nd/4.0/": "CC BY-NC-ND 4.0",
};

/** EU data-theme NAL codes with message-catalog labels. */
const KNOWN_THEMES = new Set([
  "AGRI",
  "ECON",
  "EDUC",
  "ENER",
  "ENVI",
  "GOVE",
  "HEAL",
  "INTR",
  "JUST",
  "REGI",
  "SOCI",
  "TECH",
  "TRAN",
]);

const KNOWN_PUBLISHER_TYPES = new Set([
  "NationalAuthority",
  "RegionalAuthority",
  "LocalAuthority",
  "Academia-ScientificOrganisation",
  "NonGovernmentalOrganisation",
  "NonProfitOrganisation",
  "Company",
]);

/** EU frequency NAL codes with message-catalog labels. */
const KNOWN_FREQUENCIES = new Set([
  "ANNUAL",
  "ANNUAL_2",
  "BIWEEKLY",
  "CONT",
  "DAILY",
  "IRREG",
  "MONTHLY",
  "NEVER",
  "OTHER",
  "QUARTERLY",
  "UNKNOWN",
  "UPDATE_CONT",
  "WEEKLY",
]);

const KNOWN_HVD = new Set<string>(HVD_CATEGORY_IRIS);

function iriTail(iri: string): string {
  return iri.split("/").filter(Boolean).pop() ?? iri;
}

/**
 * Live search browser over Sveriges dataportal (EntryStore API): debounced
 * free-text search with count-annotated facet filters, queried at operator
 * configuration time through `dataportalSearchAction`. Installing a hit
 * creates a `dcat` crawl source on the dataset's metadata export.
 */
export function DataportalBrowser({
  installed,
  collections,
}: {
  installed: Record<string, InstalledDataset>;
  collections: { slug: string; name: string }[];
}) {
  const t = useTranslations("OpenData.dataportal");
  const format = useFormatter();
  const [query, setQuery] = useState("");
  // Facet selections are multi-value: values OR within a facet, facets AND
  // with each other. Empty array = no filter on that facet.
  const [publisherTypes, setPublisherTypes] = useState<string[]>([]);
  const [publishers, setPublishers] = useState<string[]>([]);
  const [fileFormats, setFileFormats] = useState<string[]>([]);
  const [licenses, setLicenses] = useState<string[]>([]);
  const [themes, setThemes] = useState<string[]>([]);
  const [frequencies, setFrequencies] = useState<string[]>([]);
  const [hvdCategories, setHvdCategories] = useState<string[]>([]);
  // "Öppna data" + the "Skyddade data" picks combine into ONE OR'd
  // accessRights clause, so checking both never zeroes the result.
  const [openDataOnly, setOpenDataOnly] = useState(false);
  const [protectedRights, setProtectedRights] = useState<string[]>([]);
  const [nationalBasicData, setNationalBasicData] = useState(false);
  const [conformsToSpec, setConformsToSpec] = useState(false);
  const [apisOnly, setApisOnly] = useState(false);
  const [seriesOnly, setSeriesOnly] = useState(false);
  const [sort, setSort] = useState<"relevance" | "modified_desc" | "modified_asc">("relevance");
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<DataportalSearchResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [orgNames, setOrgNames] = useState<Record<string, string>>({});
  const [installTarget, setInstallTarget] = useState<DataportalHit | null>(null);
  // Expand-row details: one extra registry fetch per hit, cached by key.
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set());
  const [details, setDetails] = useState<Record<string, HitDetailState>>({});
  const searchSeq = useRef(0);

  function toggleExpand(hit: DataportalHit) {
    const key = `${hit.contextId}_${hit.entryId}`;
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    if (details[key]) return;
    setDetails((prev) => ({ ...prev, [key]: { status: "loading" } }));
    // Series additionally list their member datasets (dcat:inSeries).
    const membersPromise: Promise<DataportalHit[] | undefined> = hit.resourceTypes.includes(
      "dataset_series",
    )
      ? dataportalSearchAction({ inSeriesUri: hit.resourceUri, sort: "modified_desc", limit: 100 })
          .then((res) => res.hits)
          .catch(() => [])
      : Promise.resolve(undefined);
    Promise.all([
      dataportalDatasetDetailsAction({ contextId: hit.contextId, entryId: hit.entryId }),
      membersPromise,
    ])
      .then(([res, members]) =>
        setDetails((prev) => ({
          ...prev,
          [key]:
            res.metadata && res.properties
              ? { status: "ready", metadata: res.metadata, properties: res.properties, members }
              : { status: "error" },
        })),
      )
      .catch(() => setDetails((prev) => ({ ...prev, [key]: { status: "error" } })));
  }

  // Debounced live search; a sequence counter drops stale responses. The
  // loading flag flips inside the timeout — sync setState in an effect body
  // cascades renders.
  useEffect(() => {
    const seq = ++searchSeq.current;
    const timer = setTimeout(() => {
      setLoading(true);
      const accessRightsUris = [
        ...(openDataOnly ? [ACCESS_RIGHT_IRIS.public] : []),
        ...protectedRights,
      ];
      dataportalSearchAction({
        q: query.trim() || undefined,
        publisherTypeUris: publisherTypes.length > 0 ? publisherTypes : undefined,
        publisherUris: publishers.length > 0 ? publishers : undefined,
        formats: fileFormats.length > 0 ? fileFormats : undefined,
        licenseUris: licenses.length > 0 ? licenses : undefined,
        themeUris: themes.length > 0 ? themes : undefined,
        accrualPeriodicityUris: frequencies.length > 0 ? frequencies : undefined,
        hvdCategoryUris: hvdCategories.length > 0 ? hvdCategories : undefined,
        accessRightsUris: accessRightsUris.length > 0 ? accessRightsUris : undefined,
        nationalBasicData: nationalBasicData || undefined,
        conformsToSpec: conformsToSpec || undefined,
        apisOnly: apisOnly || undefined,
        seriesOnly: seriesOnly || undefined,
        sort,
        offset,
        limit: PAGE_SIZE,
      })
        .then((res) => {
          if (searchSeq.current !== seq) return;
          setResult(res);
          setError(false);
          setLoading(false);
        })
        .catch(() => {
          if (searchSeq.current !== seq) return;
          setError(true);
          setLoading(false);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [
    query,
    publisherTypes,
    publishers,
    fileFormats,
    licenses,
    themes,
    frequencies,
    hvdCategories,
    openDataOnly,
    protectedRights,
    nationalBasicData,
    conformsToSpec,
    apisOnly,
    seriesOnly,
    sort,
    offset,
  ]);

  // Resolve publisher display names for ALL facet options + visible hits —
  // the combobox filters by label client-side, so a truncated or unresolved
  // option set would be unfindable by typing (kommun names resolve from the
  // local registry server-side; the rest are batched registry lookups that
  // cache across searches).
  useEffect(() => {
    if (!result) return;
    const wanted = [
      ...new Set(
        [
          ...(result.facets.publisher ?? []).map((f) => f.value),
          ...result.hits.map((h) => h.publisherUri).filter((u): u is string => !!u),
        ].filter((uri) => !(uri in orgNames)),
      ),
    ];
    if (wanted.length === 0) return;
    let cancelled = false;
    dataportalOrganisationNamesAction(wanted)
      .then((res) => {
        if (!cancelled) setOrgNames((prev) => ({ ...prev, ...res.names }));
      })
      .catch(() => {
        // Names are decorative — URIs fall back to the org-number tail.
      });
    return () => {
      cancelled = true;
    };
    // orgNames is accumulated by this effect; keying on it would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);

  function resetPagingAnd(setter: (values: string[]) => void) {
    return (values: string[]) => {
      setOffset(0);
      setter(values);
    };
  }

  const publisherLabel = (uri: string) => orgNames[uri] ?? iriTail(uri);
  const publisherTypeLabel = (uri: string) => {
    const tail = iriTail(uri);
    return KNOWN_PUBLISHER_TYPES.has(tail)
      ? t(`publisherType.${tail}` as Parameters<typeof t>[0])
      : tail;
  };
  const themeLabel = (uri: string) => {
    const tail = iriTail(uri);
    return KNOWN_THEMES.has(tail) ? t(`theme.${tail}` as Parameters<typeof t>[0]) : tail;
  };
  const licenseLabel = (uri: string) => LICENSE_LABELS[uri] ?? iriTail(uri);
  const frequencyLabel = (uri: string) => {
    const tail = iriTail(uri);
    return KNOWN_FREQUENCIES.has(tail) ? t(`frequency.${tail}` as Parameters<typeof t>[0]) : tail;
  };
  const hvdLabel = (uri: string) => {
    const tail = iriTail(uri);
    return KNOWN_HVD.has(uri) ? t(`hvd.${tail}` as Parameters<typeof t>[0]) : tail;
  };
  const accessRightsOptionLabel = (uri: string) =>
    uri === ACCESS_RIGHT_IRIS.restricted
      ? t("accessRights.restricted")
      : uri === ACCESS_RIGHT_IRIS.nonPublic
        ? t("accessRights.nonPublic")
        : iriTail(uri);

  const dateLabel = (value: string): string | null => {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : format.dateTime(d, { dateStyle: "medium" });
  };

  /** Toggle one value in a multi-value facet selection (resets paging). */
  function facetToggle(values: string[], setter: (next: string[]) => void, value: string) {
    return {
      active: values.includes(value),
      toggle: () => {
        setOffset(0);
        setter(values.includes(value) ? values.filter((v) => v !== value) : [...values, value]);
      },
    };
  }

  type HitMetaPart = {
    key: string;
    text: string;
    mono?: boolean;
    /** Present when the value is a facet — renders as a toggle button. */
    filter?: { active: boolean; toggle: () => void };
  };

  // The dot-separated metadata line under each hit: everything the search
  // response carries that isn't already shown elsewhere in the row. Facet
  // values (publisher, theme, format, license) toggle themselves as filters.
  function hitMetaParts(hit: DataportalHit): HitMetaPart[] {
    const parts: HitMetaPart[] = [];
    if (hit.publisherUri) {
      parts.push({
        key: "publisher",
        text: publisherLabel(hit.publisherUri),
        filter: facetToggle(publishers, setPublishers, hit.publisherUri),
      });
    }
    // Dataset-declared modified wins; the registry entry's harvest time is the fallback.
    const updated = hit.modified ?? hit.entryModified;
    const updatedLabel = updated ? dateLabel(updated) : null;
    if (updatedLabel)
      parts.push({ key: "updated", text: t("hit.updated", { date: updatedLabel }) });
    const issuedLabel = hit.issued ? dateLabel(hit.issued) : null;
    if (issuedLabel) parts.push({ key: "issued", text: t("hit.published", { date: issuedLabel }) });
    else {
      const createdLabel = hit.entryCreated ? dateLabel(hit.entryCreated) : null;
      if (createdLabel)
        parts.push({ key: "created", text: t("hit.onPortalSince", { date: createdLabel }) });
    }
    for (const theme of hit.themes) {
      parts.push({
        key: `theme:${theme}`,
        text: themeLabel(theme),
        filter: facetToggle(themes, setThemes, theme),
      });
    }
    if (hit.licenseUri) {
      parts.push({
        key: "license",
        text: licenseLabel(hit.licenseUri),
        filter: facetToggle(licenses, setLicenses, hit.licenseUri),
      });
    }
    for (const f of hit.formats.slice(0, 3)) {
      parts.push({
        key: `format:${f}`,
        text: f,
        mono: true,
        filter: facetToggle(fileFormats, setFileFormats, f),
      });
    }
    if (hit.distributionCount > 0)
      parts.push({ key: "dist", text: t("hit.distributions", { count: hit.distributionCount }) });
    return parts;
  }

  // Outbound links the hit carries: landing page ("Information om åtkomst" on
  // the portal), API docs / specs, and the serving API. Distribution
  // download/access URLs only exist in the full metadata export, not in
  // search hits — those show after install, or on the portal's detail page.
  function hitLinks(hit: DataportalHit): Array<{ key: string; href: string; label: string }> {
    const links: Array<{ key: string; href: string; label: string }> = [];
    const host = (url: string) => {
      try {
        return new URL(url).host;
      } catch {
        return url;
      }
    };
    if (hit.landingPage?.startsWith("http")) {
      links.push({ key: "landing", href: hit.landingPage, label: t("hit.accessInfo") });
    }
    for (const url of hit.conformsTo.filter((u) => u.startsWith("http"))) {
      links.push({ key: `docs:${url}`, href: url, label: `${t("hit.apiDocs")} (${host(url)})` });
    }
    const api = hit.endpointUrl ?? hit.servedByDataService;
    if (api?.startsWith("http")) {
      links.push({ key: "api", href: api, label: `${t("hit.api")} (${host(api)})` });
    }
    return links;
  }

  const from = offset + 1;
  const to = Math.min(offset + PAGE_SIZE, result?.total ?? 0);

  return (
    <div className="grid gap-4">
      <div className="grid gap-2">
        <Label htmlFor="dataportalSearch">{t("searchLabel")}</Label>
        <InputGroup>
          <InputGroupInput
            id="dataportalSearch"
            value={query}
            placeholder={t("searchPlaceholder")}
            autoComplete="off"
            onChange={(e) => {
              setOffset(0);
              setQuery(e.target.value);
            }}
          />
        </InputGroup>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <FacetCombobox
          id="facetPublisherType"
          label={t("filters.publisherType")}
          selected={publisherTypes}
          onChange={resetPagingAnd(setPublisherTypes)}
          options={result?.facets.publisherType}
          optionLabel={publisherTypeLabel}
        />
        <FacetCombobox
          id="facetPublisher"
          label={t("filters.publisher")}
          selected={publishers}
          onChange={resetPagingAnd(setPublishers)}
          options={result?.facets.publisher}
          optionLabel={publisherLabel}
        />
        <FacetCombobox
          id="facetTheme"
          label={t("filters.theme")}
          selected={themes}
          onChange={resetPagingAnd(setThemes)}
          options={result?.facets.theme}
          optionLabel={themeLabel}
        />
        <FacetCombobox
          id="facetFormat"
          label={t("filters.format")}
          selected={fileFormats}
          onChange={resetPagingAnd(setFileFormats)}
          options={result?.facets.format}
          optionLabel={(v) => v}
        />
        <FacetCombobox
          id="facetLicense"
          label={t("filters.license")}
          selected={licenses}
          onChange={resetPagingAnd(setLicenses)}
          options={result?.facets.license}
          optionLabel={licenseLabel}
        />
        <FacetCombobox
          id="facetFrequency"
          label={t("filters.frequency")}
          selected={frequencies}
          onChange={resetPagingAnd(setFrequencies)}
          options={result?.facets.accrualPeriodicity}
          optionLabel={frequencyLabel}
        />
        <FacetCombobox
          id="facetHvd"
          label={t("filters.hvd")}
          selected={hvdCategories}
          onChange={resetPagingAnd(setHvdCategories)}
          // The portal offers exactly the six EU HVD categories.
          options={result?.facets.hvdCategory?.filter((o) => KNOWN_HVD.has(o.value))}
          optionLabel={hvdLabel}
        />
        <FacetCombobox
          id="facetProtected"
          label={t("filters.protectedData")}
          selected={protectedRights}
          onChange={resetPagingAnd(setProtectedRights)}
          options={result?.facets.accessRights?.filter((o) => o.value !== ACCESS_RIGHT_IRIS.public)}
          optionLabel={accessRightsOptionLabel}
        />
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        {(
          [
            ["openData", openDataOnly, setOpenDataOnly],
            ["nationalData", nationalBasicData, setNationalBasicData],
            ["conformsToSpec", conformsToSpec, setConformsToSpec],
            ["apisOnly", apisOnly, setApisOnly],
            ["seriesOnly", seriesOnly, setSeriesOnly],
          ] as const
        ).map(([key, value, setter]) => (
          <div key={key} className="flex items-center gap-2">
            <Checkbox
              id={`flag-${key}`}
              checked={value}
              onCheckedChange={(checked) => {
                setOffset(0);
                setter(checked === true);
              }}
            />
            <Label htmlFor={`flag-${key}`} className="cursor-pointer text-xs font-normal">
              {t(`filters.${key}` as Parameters<typeof t>[0])}
            </Label>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground text-sm" role="status">
          {loading
            ? t("searching")
            : error
              ? t("error")
              : result
                ? t("resultCount", { count: result.total })
                : null}
        </p>
        <div className="flex items-center gap-2">
          <Label htmlFor="dataportalSort" className="text-muted-foreground text-xs">
            {t("sort.label")}
          </Label>
          <Select
            value={sort}
            onValueChange={(v) => {
              if (!v) return;
              setOffset(0);
              setSort(v as typeof sort);
            }}
          >
            <SelectTrigger id="dataportalSort" className="w-44">
              {/* Base UI Select.Value renders the raw value — map it to the label. */}
              <SelectValue>
                {(v: unknown) => t(`sort.${String(v)}` as Parameters<typeof t>[0])}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {(["relevance", "modified_desc", "modified_asc"] as const).map((s) => (
                <SelectItem key={s} value={s}>
                  {t(`sort.${s}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {loading && !result ? (
        <div className="grid gap-2">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      ) : result && result.hits.length === 0 && !loading ? (
        <p className="text-muted-foreground text-sm">{t("empty")}</p>
      ) : result ? (
        <ul className="divide-border border-border grid divide-y rounded-md border">
          {result.hits.map((hit) => {
            const key = `${hit.contextId}_${hit.entryId}`;
            const installedItem = installed[key];
            return (
              <li key={key} className="grid gap-3 p-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href={dataportalDetailUrl(hit.resourceTypes, hit.contextId, hit.entryId)}
                        target="_blank"
                        rel="noreferrer"
                        className="hover:text-brand text-sm font-medium underline-offset-4 hover:underline"
                      >
                        {hit.title ?? hit.resourceUri}
                        <ArrowUpRight
                          className="ml-0.5 inline size-3.5 align-text-top"
                          strokeWidth={1.75}
                          aria-hidden
                        />
                      </a>
                      {hit.resourceTypes.includes("dataset") ? (
                        <Badge variant="outline">{t("typeBadge.dataset")}</Badge>
                      ) : null}
                      {hit.resourceTypes.includes("data_service") ? (
                        <Badge variant="outline">{t("typeBadge.dataService")}</Badge>
                      ) : null}
                      {hit.resourceTypes.includes("dataset_series") ? (
                        <Badge variant="outline">{t("typeBadge.datasetSeries")}</Badge>
                      ) : null}
                      {/* PUBLIC is the norm — only flag the restricted ones. */}
                      {hit.accessRightsUri && !hit.accessRightsUri.endsWith("/PUBLIC") ? (
                        <Badge variant="outline">
                          {t(
                            hit.accessRightsUri.endsWith("/RESTRICTED")
                              ? "accessRights.restricted"
                              : "accessRights.nonPublic",
                          )}
                        </Badge>
                      ) : null}
                    </div>
                    {hit.description ? (
                      <p className="text-muted-foreground mt-1 line-clamp-2 text-xs">
                        {hit.description}
                      </p>
                    ) : null}
                    <div className="text-muted-foreground mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                      {hitMetaParts(hit).map((part, i) => (
                        <span key={part.key} className="inline-flex items-center gap-x-2">
                          {i > 0 ? <span aria-hidden>·</span> : null}
                          {part.filter ? (
                            <button
                              type="button"
                              aria-pressed={part.filter.active}
                              title={t("hit.toggleFilterTitle", { value: part.text })}
                              onClick={part.filter.toggle}
                              className={`${part.mono ? "font-mono" : ""}hover:text-foreground cursor-pointer underline decoration-dotted underline-offset-2 ${
                                part.filter.active ? "text-foreground font-medium" : ""
                              }`}
                            >
                              {part.text}
                            </button>
                          ) : (
                            <span className={part.mono ? "font-mono" : undefined}>{part.text}</span>
                          )}
                        </span>
                      ))}
                    </div>
                    {hit.keywords.length > 0 ? (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {hit.keywords.slice(0, 6).map((kw) => (
                          <button
                            key={kw}
                            type="button"
                            title={t("hit.searchKeywordTitle", { value: kw })}
                            onClick={() => {
                              setOffset(0);
                              setQuery(kw);
                            }}
                            className="bg-muted text-muted-foreground hover:text-foreground cursor-pointer rounded-sm px-1.5 py-px text-[11px]"
                          >
                            {kw}
                          </button>
                        ))}
                      </div>
                    ) : null}
                    {hitLinks(hit).length > 0 ? (
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px]">
                        {hitLinks(hit).map((link) => (
                          <a
                            key={link.key}
                            href={link.href}
                            target="_blank"
                            rel="noreferrer"
                            title={link.href}
                            className="text-brand inline-flex items-center gap-0.5 underline-offset-2 hover:underline"
                          >
                            {link.label}
                            <ArrowUpRight className="size-3" strokeWidth={1.75} aria-hidden />
                          </a>
                        ))}
                      </div>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {installedItem ? (
                      <Link
                        href={`/crawls/${installedItem.sourceId}`}
                        className="inline-flex items-center gap-1.5 text-sm underline-offset-4 hover:underline"
                      >
                        <span aria-hidden className="bg-success size-1.5 rounded-full" />
                        {t("installed")}
                      </Link>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setInstallTarget(hit)}
                      >
                        {t("install")}
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-expanded={expandedKeys.has(key)}
                      aria-label={t("details.toggleAria", { name: hit.title ?? key })}
                      onClick={() => toggleExpand(hit)}
                    >
                      {expandedKeys.has(key) ? (
                        <ChevronUp className="size-4" strokeWidth={1.75} aria-hidden />
                      ) : (
                        <ChevronDown className="size-4" strokeWidth={1.75} aria-hidden />
                      )}
                    </Button>
                  </div>
                </div>
                {expandedKeys.has(key) ? (
                  <HitDetails
                    state={details[key]}
                    t={t}
                    installed={installed}
                    onInstall={setInstallTarget}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {result && result.total > PAGE_SIZE ? (
        <div className="flex items-center justify-between">
          <p className="text-muted-foreground text-xs">
            {t("pageInfo", { from, to, total: result.total })}
          </p>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={offset === 0 || loading}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
            >
              <ChevronLeft className="size-4" strokeWidth={1.75} aria-hidden />
              {t("previous")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={offset + PAGE_SIZE >= result.total || loading}
              onClick={() => setOffset(offset + PAGE_SIZE)}
            >
              {t("next")}
              <ChevronRight className="size-4" strokeWidth={1.75} aria-hidden />
            </Button>
          </div>
        </div>
      ) : null}

      <InstallDataportalDialog
        hit={installTarget}
        publisherName={
          installTarget?.publisherUri ? publisherLabel(installTarget.publisherUri) : null
        }
        collections={collections}
        onClose={() => setInstallTarget(null)}
      />
    </div>
  );
}

/**
 * Expanded row: the distributions from the entry's full metadata export —
 * the portal's "Åtkomst" / "Ladda ned" links live here, not in search hits.
 */
function HitDetails({
  state,
  t,
  installed,
  onInstall,
}: {
  state: HitDetailState | undefined;
  t: ReturnType<typeof useTranslations<"OpenData.dataportal">>;
  installed: Record<string, InstalledDataset>;
  onInstall: (hit: DataportalHit) => void;
}) {
  if (!state || state.status === "loading") {
    return <Skeleton className="h-12 w-full" />;
  }
  if (state.status === "error") {
    return <p className="text-destructive text-xs">{t("details.error")}</p>;
  }
  const { distributions } = state.metadata;
  const detailLink = (href: string, label: string) => (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      title={href}
      className="text-brand inline-flex items-center gap-0.5 underline-offset-2 hover:underline"
    >
      {label}
      <ArrowUpRight className="size-3" strokeWidth={1.75} aria-hidden />
    </a>
  );
  return (
    <div className="border-border-subtle bg-muted/30 grid gap-3 rounded-md border p-3 text-xs">
      {state.members !== undefined ? (
        <div className="grid gap-2">
          <h4 className="font-medium">{t("details.members")}</h4>
          {state.members.length === 0 ? (
            <p className="text-muted-foreground">{t("details.noMembers")}</p>
          ) : (
            <ul className="grid gap-1">
              {state.members.map((member) => {
                const memberKey = `${member.contextId}_${member.entryId}`;
                const installedItem = installed[memberKey];
                return (
                  <li key={memberKey} className="flex items-center justify-between gap-3">
                    <a
                      href={dataportalDetailUrl(
                        member.resourceTypes,
                        member.contextId,
                        member.entryId,
                      )}
                      target="_blank"
                      rel="noreferrer"
                      className="hover:text-brand min-w-0 truncate underline-offset-2 hover:underline"
                    >
                      {member.title ?? member.resourceUri}
                      <ArrowUpRight
                        className="ml-0.5 inline size-3 align-text-top"
                        strokeWidth={1.75}
                        aria-hidden
                      />
                    </a>
                    {installedItem ? (
                      <Link
                        href={`/crawls/${installedItem.sourceId}`}
                        className="inline-flex shrink-0 items-center gap-1.5 underline-offset-2 hover:underline"
                      >
                        <span aria-hidden className="bg-success size-1.5 rounded-full" />
                        {t("installed")}
                      </Link>
                    ) : (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => onInstall(member)}
                      >
                        {t("install")}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
      <div className="grid gap-2">
        <h4 className="font-medium">{t("details.distributions")}</h4>
        {distributions.length === 0 ? (
          <p className="text-muted-foreground">{t("details.noDistributions")}</p>
        ) : (
          <ul className="grid gap-2">
            {distributions.map((d) => (
              <li key={d.iri} className="grid gap-0.5">
                <div className="flex flex-wrap items-center gap-x-2">
                  <span className="font-medium">{d.title ?? d.iri}</span>
                  {d.mediaType ? (
                    <span className="text-muted-foreground font-mono text-[11px]">
                      {d.mediaType}
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                  {d.downloadUrl ? detailLink(d.downloadUrl, t("details.download")) : null}
                  {d.accessUrl ? detailLink(d.accessUrl, t("details.access")) : null}
                  {d.endpointUrl ? detailLink(d.endpointUrl, t("hit.api")) : null}
                  {[
                    ...new Set([
                      ...(d.endpointDescription ? [d.endpointDescription] : []),
                      ...d.conformsTo,
                    ]),
                  ]
                    .filter((u) => u.startsWith("http"))
                    .map((u) => (
                      <span key={u}>{detailLink(u, t("hit.apiDocs"))}</span>
                    ))}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="grid gap-2">
        <h4 className="font-medium">{t("details.properties")}</h4>
        <dl className="grid gap-1">
          {state.properties.map((prop) => (
            <div key={prop.predicate} className="grid grid-cols-[12rem_minmax(0,1fr)] gap-2">
              <dt className="text-muted-foreground truncate font-mono" title={prop.predicate}>
                {prop.predicate}
              </dt>
              <dd className="grid min-w-0 gap-0.5">
                {prop.values.map((v, i) =>
                  v.href ? (
                    <a
                      key={`${v.href}:${i}`}
                      href={v.href}
                      target="_blank"
                      rel="noreferrer"
                      title={v.href}
                      className="text-brand truncate underline-offset-2 hover:underline"
                    >
                      {v.text}
                    </a>
                  ) : (
                    <span key={`${v.text}:${i}`} className="break-words">
                      {v.text}
                    </span>
                  ),
                )}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

/**
 * Multi-select facet filter: a searchable Base UI Combobox with chips. Items
 * are the facet's values for the CURRENT query (with live counts), filtered
 * by typing against the display label. Selected values stay selectable even
 * when the narrowed facet response no longer lists them.
 */
function FacetCombobox({
  id,
  label,
  selected,
  onChange,
  options,
  optionLabel,
}: {
  id: string;
  label: string;
  selected: string[];
  onChange: (values: string[]) => void;
  options: DataportalFacetValue[] | undefined;
  optionLabel: (value: string) => string;
}) {
  const t = useTranslations("OpenData.dataportal");
  const tCommon = useTranslations("Common");
  const format = useFormatter();
  const anchorRef = useComboboxAnchor();
  const [input, setInput] = useState("");

  const visible = (options ?? []).filter((o) => o.count > 0);
  const countByValue = new Map(visible.map((o) => [o.value, o.count]));
  const items = [...new Set([...selected, ...visible.map((o) => o.value)])];

  return (
    <div className="grid min-w-0 gap-1">
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
      <Combobox
        items={items}
        multiple
        autoHighlight
        openOnInputClick
        value={selected}
        onValueChange={(next: string[]) => {
          onChange(next);
          setInput("");
        }}
        inputValue={input}
        onInputValueChange={(v: string) => setInput(v)}
        itemToStringLabel={(v: string) => optionLabel(v)}
      >
        {/* Anchor the popup to the whole chips box so it matches the field width. */}
        <div ref={anchorRef} className="w-full min-w-0">
          <ComboboxChips>
            {selected.map((v) => (
              <ComboboxChip key={v}>{optionLabel(v)}</ComboboxChip>
            ))}
            <ComboboxChipsInput
              id={id}
              placeholder={selected.length === 0 ? t("filters.all") : undefined}
            />
          </ComboboxChips>
        </div>
        <ComboboxContent anchor={anchorRef} className="w-(--anchor-width) min-w-(--anchor-width)">
          <ComboboxEmpty className="px-3 py-2 text-xs">{tCommon("noMatches")}</ComboboxEmpty>
          <ComboboxList>
            {(item: unknown) => {
              const v = item as string;
              const count = countByValue.get(v);
              return (
                <ComboboxItem key={v} value={v}>
                  <span className="min-w-0 flex-1 truncate">{optionLabel(v)}</span>
                  {count !== undefined ? (
                    <span className="text-muted-foreground text-xs tabular-nums">
                      {format.number(count)}
                    </span>
                  ) : null}
                </ComboboxItem>
              );
            }}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
    </div>
  );
}

/** Target-space picker for installing one dataportal dataset as a dcat source. */
function InstallDataportalDialog({
  hit,
  publisherName,
  collections,
  onClose,
}: {
  hit: DataportalHit | null;
  publisherName: string | null;
  collections: { slug: string; name: string }[];
  onClose: () => void;
}) {
  const t = useTranslations("OpenData.dataportal.installDialog");
  const router = useRouter();
  const [space, setSpace] = useState<string>(AUTO_SPACE);
  const [runNow, setRunNow] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  function close() {
    onClose();
    setTimeout(() => {
      setSpace(AUTO_SPACE);
      setRunNow(true);
      setSubmitting(false);
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!hit) return;
    setSubmitting(true);
    try {
      await installCatalogSourceAction({
        kind: "dataportal",
        contextId: hit.contextId,
        dataportalEntryId: hit.entryId,
        name: hit.title ?? hit.resourceUri,
        publisherName: publisherName ?? t("unknownPublisher"),
        collectionSlug: space === AUTO_SPACE ? undefined : space,
        runNow,
      });
      toast.success(t("toastSuccess"));
      close();
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  const autoName = publisherName ?? t("unknownPublisher");

  return (
    <FormDialog
      open={hit !== null}
      onOpenChange={(next) => (next ? undefined : close())}
      contentClassName="sm:max-w-lg"
      title={hit?.title ?? ""}
      description={t("description")}
      onSubmit={onSubmit}
      submitLabel={submitting ? t("submitting") : t("submit")}
      submitting={submitting}
    >
      <div className="grid gap-2">
        <Label htmlFor="dataportalSpace">{t("spaceLabel")}</Label>
        <Select value={space} onValueChange={(v) => v && setSpace(v as string)}>
          <SelectTrigger id="dataportalSpace" className="w-full">
            {/* Base UI Select.Value renders the raw value — map it to the label. */}
            <SelectValue>
              {(v: unknown) =>
                v === AUTO_SPACE
                  ? t("spaceAuto", { name: autoName })
                  : (collections.find((c) => c.slug === v)?.name ?? String(v))
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={AUTO_SPACE}>{t("spaceAuto", { name: autoName })}</SelectItem>
            {collections.map((c) => (
              <SelectItem key={c.slug} value={c.slug}>
                {c.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-muted-foreground text-xs">{t("spaceHint")}</p>
      </div>

      <div className="flex items-center gap-2">
        <Checkbox
          id="dataportalRunNow"
          checked={runNow}
          onCheckedChange={(checked) => setRunNow(checked === true)}
        />
        <Label htmlFor="dataportalRunNow" className="cursor-pointer">
          {t("runNowLabel")}
        </Label>
      </div>
    </FormDialog>
  );
}
