"use client";

import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { Combobox } from "@base-ui/react/combobox";
import {
  Check,
  ChevronRight,
  ExternalLink,
  Globe,
  Info,
  Landmark,
  Loader2,
  Rss,
  TriangleAlert,
} from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { CollectionSelect, NO_COLLECTION_VALUE } from "@/components/collection-select";
import type {
  CreatedCollection,
  EmbeddingModelOption,
} from "@/components/inline-collection-create";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  CrawlScopeFields,
  IndexingSettingsFields,
  IndexLinkedDatasetsField,
  IndexLinkedFilesField,
  SourceUrlField,
  stripProtocol,
  type CrawlScope,
  type CrawlType,
} from "../../_components/crawl-config-fields";
import {
  DEFAULT_REFRESH_MINUTES,
  parseInterval,
  parseOptionalRate,
  parsePatternLines,
} from "@/lib/crawl-config-form";
import { ExistingSourcePicker } from "./existing-source-picker";
import {
  createOrphanSourceAction,
  createSourceAction,
  createSubScopeAction,
  lookupMunicipalityByUrlAction,
  previewSourceAction,
  sitemapCoverageAction,
  triggerRunAction,
} from "@/app/actions/sources";
import type { ScopeCheckResponse } from "@/lib/schemas/scope-check";
import type { SitemapProbeStatus } from "@oddly-even/kravla";
import { Link } from "@/i18n/navigation";
import {
  allMunicipalities,
  isRegistryEmpty,
  preferredPortalFor,
  type MunicipalityClient,
} from "@/lib/municipalities.client";
import {
  CATALOG_SECTORS,
  findCatalogEntryByUrl,
  findFeedTemplateByUrl,
  listCatalogEntries,
  type CatalogSector,
  type CrawlCatalogEntry,
  type FeedCatalogEntry,
} from "@/lib/source-catalog";

type PreviewResult = Awaited<ReturnType<typeof previewSourceAction>>;

function muniKey(m: MunicipalityClient): string {
  return m.orgNumber ?? m.name;
}

export type AvailableCollection = { slug: string; name: string; embeddingModelName?: string };

type ScopeState =
  | { kind: "idle" }
  | { kind: "loading"; previous?: ScopeCheckResponse }
  | { kind: "ready"; result: ScopeCheckResponse };

export function NewSourceDialog({
  collectionSlug,
  availableCollections,
  embeddingModelName,
  embeddingModels = [],
  defaultEmbeddingModelId,
  autoOpen = false,
  open: controlledOpen,
  onOpenChange,
  hideTrigger = false,
  openButtonLabel,
}: {
  collectionSlug?: string;
  availableCollections?: AvailableCollection[];
  /** Model name when collectionSlug is fixed (from collection detail page). */
  embeddingModelName?: string;
  /** Embedding models offered by the inline "create knowledge space" form. */
  embeddingModels?: EmbeddingModelOption[];
  defaultEmbeddingModelId?: string;
  autoOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  hideTrigger?: boolean;
  openButtonLabel?: string;
}) {
  const t = useTranslations("Collections.sources.new");
  const tFields = useTranslations("CrawlConfig");
  const tExisting = useTranslations("Collections.sources.existing");
  const tScope = useTranslations("Collections.sources.new.scope");
  const tPreview = useTranslations("Collections.sources.new.preview");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(autoOpen);
  const open = controlledOpen ?? uncontrolledOpen;
  // "Befintlig källa" tab — only meaningful when a target collection is fixed
  // (the orphan/global add flow has nothing to link into).
  const showExistingTab = collectionSlug !== undefined;
  const [sourceMode, setSourceMode] = useState<"new" | "existing">("new");
  // Stores just the domain+path portion; `https://` is a fixed visual prefix.
  const [urlInput, setUrlInput] = useState("");
  const [crawlType, setCrawlType] = useState<CrawlType>("crawl");
  const [depth, setDepth] = useState(1);
  const [crawlScope, setCrawlScope] = useState<CrawlScope>("path_prefix");
  const [runNow, setRunNow] = useState(true);
  // Open-ePlatform-only state: registry-backed muni picker + URL ↔ muni
  // coupling guard. The static SKL registry is bundled, so we resolve once.
  const munis = useMemo(() => allMunicipalities(), []);
  const registryEmpty = useMemo(() => isRegistryEmpty(), []);
  const [selectedMuni, setSelectedMuni] = useState<MunicipalityClient | null>(null);
  const [manualUrlEdit, setManualUrlEdit] = useState(false);
  const skipNextUrlLookupRef = useRef(false);
  // Feed-only state: curated catalog picker + URL ↔ entry coupling guard.
  const feedTemplates = useMemo(
    () => listCatalogEntries({ kind: "feed" }) as FeedCatalogEntry[],
    [],
  );
  const [selectedTemplate, setSelectedTemplate] = useState<FeedCatalogEntry | null>(null);
  const skipNextFeedLookupRef = useRef(false);
  // Website-only state: the crawl presets of the source catalog (Boverket,
  // Skolverket, …) + an opt-in sector filter. A preset only prefills the form.
  const crawlCatalog = useMemo(
    () => listCatalogEntries({ kind: "crawl" }) as CrawlCatalogEntry[],
    [],
  );
  const crawlSectors = useMemo(
    () => CATALOG_SECTORS.filter((s) => crawlCatalog.some((e) => e.sectors.includes(s))),
    [crawlCatalog],
  );
  const [crawlSectorFilter, setCrawlSectorFilter] = useState<CatalogSector | null>(null);
  const filteredCrawlCatalog = useMemo(
    () =>
      crawlSectorFilter
        ? crawlCatalog.filter((e) => e.sectors.includes(crawlSectorFilter))
        : crawlCatalog,
    [crawlCatalog, crawlSectorFilter],
  );
  const [selectedCrawlEntry, setSelectedCrawlEntry] = useState<CrawlCatalogEntry | null>(null);
  const skipNextCrawlLookupRef = useRef(false);
  // Set once the operator changes the crawl type by hand, so the ancestor
  // preselect (below) stops overriding their choice.
  const manualCrawlTypeEditRef = useRef(false);
  const isEplatform = crawlType === "open_eplatform";
  const isFeed = crawlType === "feed";
  // The top-level source kind, derived from `crawlType` (the single
  // discriminator). "website" bundles crawl + sitemap — that nuance is chosen
  // (and auto-detected) further down, inside the Indexing section.
  const sourceKind: "website" | "eplatform" | "feed" = isEplatform
    ? "eplatform"
    : isFeed
      ? "feed"
      : "website";
  const [pickedCollectionSlug, setPickedCollectionSlug] = useState<string>(
    collectionSlug ? "" : NO_COLLECTION_VALUE,
  );
  // Collections created inline via the picker, merged ahead of the
  // server-provided list so a freshly-made one is immediately selectable
  // (and feeds the embedding-model badge below) without a round-trip.
  const [createdCollections, setCreatedCollections] = useState<AvailableCollection[]>([]);
  const collectionOptions = [...createdCollections, ...(availableCollections ?? [])];
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [indexLinkedFiles, setIndexLinkedFiles] = useState(false);
  const [indexLinkedDatasets, setIndexLinkedDatasets] = useState(false);
  const [excludePatternsText, setExcludePatternsText] = useState("");
  const [refreshIntervalText, setRefreshIntervalText] = useState(String(DEFAULT_REFRESH_MINUTES));
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [maxRpmText, setMaxRpmText] = useState("");
  const [requestDelayText, setRequestDelayText] = useState("");
  const [scopeState, setScopeState] = useState<ScopeState>({ kind: "idle" });
  // When an ancestor crawl already covers the URL, the per-crawl settings are
  // hidden behind this opt-in: the default path reuses the ancestor as a
  // sub-scope; opening this reveals the (divergent) separate-crawl settings.
  const [separateCrawl, setSeparateCrawl] = useState(false);
  // Sitemap coverage under the prefix for a sitemap ancestor — the true
  // reuse potential when the parent is only partially indexed.
  const [sitemapCoverage, setSitemapCoverage] = useState<
    { kind: "idle" } | { kind: "loading" } | { kind: "ready"; count: number }
  >({ kind: "idle" });
  // Live "does this site publish a sitemap?" probe — gates the Sitemap-driven
  // crawl type. `status` defaults to "path" (available) so the option stays
  // selectable until a definitive result lands (never blocked mid-probe).
  const [sitemapDetect, setSitemapDetect] = useState<{
    kind: "idle" | "loading" | "done";
    status: SitemapProbeStatus;
  }>({ kind: "idle", status: "path" });
  // Feed-only: resolve the entered URL to its RSS/Atom feed (following
  // `<link rel="alternate">` autodiscovery when it's a page), so the operator
  // sees what they'll actually subscribe to before creating the source.
  const [feedDetect, setFeedDetect] = useState<
    | { kind: "idle" }
    | { kind: "loading" }
    | { kind: "done"; found: false }
    | {
        kind: "done";
        found: true;
        feedUrl: string;
        title: string | null;
        itemCount: number;
        discovered: boolean;
      }
  >({ kind: "idle" });
  // Disable the option only when the host is up but serves no sitemap (`none`).
  // On `unreachable` (host momentarily down) keep it enabled — a transient
  // failure shouldn't lock the operator out of a sitemap that exists.
  const sitemapDisabled = sitemapDetect.kind === "done" && sitemapDetect.status === "none";
  const sitemapUnreachable =
    sitemapDetect.kind === "done" && sitemapDetect.status === "unreachable";
  // A sitemap was positively discovered (robots.txt directive or a verified
  // path) — drives both the auto-select default and the "recommended" notice.
  const sitemapAvailable =
    sitemapDetect.kind === "done" &&
    (sitemapDetect.status === "robots" || sitemapDetect.status === "path");
  const sitemapChecking = sitemapDetect.kind === "loading";

  const isOrphanMode = !collectionSlug && pickedCollectionSlug === NO_COLLECTION_VALUE;
  const effectiveSlug =
    collectionSlug ?? (pickedCollectionSlug && !isOrphanMode ? pickedCollectionSlug : null);
  const collectionDecided = collectionSlug !== undefined || pickedCollectionSlug !== "";

  const activeModelName =
    embeddingModelName ??
    collectionOptions.find((c) => c.slug === effectiveSlug)?.embeddingModelName ??
    null;

  const fullUrl = urlInput ? `https://${urlInput}` : "";

  // Derive whether an exact-match source was found (same model)
  const scopeResult = scopeState.kind === "ready" ? scopeState.result : null;
  const hasExactMatch = !!scopeResult?.sameModel.exact;
  // An existing exact/ancestor source the form should mirror. While one is
  // present the crawl-type is driven by that preset, so the sitemap
  // auto-select below stands down (it must not override a reuse decision).
  const hasSourcePreset = !!(scopeResult?.sameModel.exact ?? scopeResult?.sameModel.ancestor);

  function setDialogOpen(next: boolean) {
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  }

  function close() {
    setDialogOpen(false);
    setTimeout(() => {
      setSourceMode("new");
      setUrlInput("");
      setCrawlType("crawl");
      setDepth(1);
      setCrawlScope("path_prefix");
      setRunNow(true);
      setPickedCollectionSlug(collectionSlug ? "" : NO_COLLECTION_VALUE);
      setIndexLinkedFiles(false);
      setIndexLinkedDatasets(false);
      setExcludePatternsText("");
      setRefreshIntervalText(String(DEFAULT_REFRESH_MINUTES));
      setAutoRefresh(true);
      setSeparateCrawl(false);
      manualCrawlTypeEditRef.current = false;
      setPreview(null);
      setSelectedMuni(null);
      setSelectedTemplate(null);
      setSelectedCrawlEntry(null);
      setCrawlSectorFilter(null);
      setManualUrlEdit(false);
      setScopeState({ kind: "idle" });
      setSitemapDetect({ kind: "idle", status: "path" });
      setFeedDetect({ kind: "idle" });
    }, 200);
  }

  // Valid as soon as the domain has at least one dot (e.g. "example.com").
  const urlIsValid = urlInput.includes(".");

  // Debounced scope-check. Fires quickly (150ms) for snappy feedback.
  useEffect(() => {
    if (!open || !urlIsValid) return;

    const controller = new AbortController();
    const handle = setTimeout(async () => {
      setScopeState((prev) => ({
        kind: "loading",
        previous:
          prev.kind === "ready" ? prev.result : prev.kind === "loading" ? prev.previous : undefined,
      }));
      try {
        const params = new URLSearchParams({ url: fullUrl });
        if (effectiveSlug) params.set("collectionSlug", effectiveSlug);
        const res = await fetch(`/api/sources/scope-check?${params.toString()}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!res.ok) return;
        const result = (await res.json()) as ScopeCheckResponse;
        setScopeState({ kind: "ready", result });
        // Preselect the crawl settings from the existing source so the form
        // mirrors what will actually be added. An exact same-URL match wins
        // (submit reuses that source as-is via URL-only dedup, so the form
        // must show its real settings, not the defaults); otherwise a covering
        // ancestor seeds a matching sub-path crawl. The operator can still
        // change them — that flips the manual flag off this path.
        const preset = result.sameModel.exact ?? result.sameModel.ancestor;
        if (preset && !manualCrawlTypeEditRef.current) {
          setCrawlType(preset.crawlType);
          setDepth(preset.depth);
          setCrawlScope(preset.crawlScope);
          setRefreshIntervalText(String(preset.refreshIntervalMinutes));
        }
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
      }
    }, 150);
    return () => {
      clearTimeout(handle);
      controller.abort();
    };
  }, [fullUrl, open, effectiveSlug, urlIsValid]);

  // Debounced sitemap probe. Slower (400ms) than scope-check since it makes
  // its own network round-trip; drives the Sitemap-driven option's disabled
  // state. Skipped for open-eplatform (no sitemap concept there). All state
  // updates run inside the timer (never synchronously in the effect body) to
  // satisfy the no-cascading-render rule — mirrors the sitemapCoverage effect.
  useEffect(() => {
    const active = open && urlIsValid && !isEplatform && !isFeed;
    const controller = new AbortController();
    let cancelled = false;
    const handle = setTimeout(
      async () => {
        if (!active) {
          if (!cancelled) setSitemapDetect({ kind: "idle", status: "path" });
          return;
        }
        if (!cancelled) setSitemapDetect((prev) => ({ kind: "loading", status: prev.status }));
        try {
          const params = new URLSearchParams({ url: fullUrl });
          const res = await fetch(`/api/sources/sitemap-detect?${params.toString()}`, {
            signal: controller.signal,
            cache: "no-store",
          });
          if (!res.ok || cancelled) return;
          const { status } = (await res.json()) as { status: SitemapProbeStatus };
          if (!cancelled) setSitemapDetect({ kind: "done", status });
        } catch (err) {
          if (err instanceof Error && err.name === "AbortError") return;
        }
      },
      active ? 400 : 0,
    );
    return () => {
      cancelled = true;
      clearTimeout(handle);
      controller.abort();
    };
  }, [fullUrl, open, urlIsValid, isEplatform, isFeed]);

  // If the sitemap type was preselected (e.g. from a sitemap ancestor) but the
  // live probe finds no sitemap, fall back to the link-following crawl so the
  // operator isn't left on a disabled-but-selected option. Deferred via a
  // 0ms timer so the reset doesn't run synchronously in the effect body.
  useEffect(() => {
    if (!(sitemapDisabled && crawlType === "sitemap")) return;
    const handle = setTimeout(() => {
      setCrawlType("crawl");
      setCrawlScope("path_prefix");
      if (depth === 0) setDepth(1);
    }, 0);
    return () => clearTimeout(handle);
  }, [sitemapDisabled, crawlType, depth]);

  // The inverse: when the live probe confirms the site publishes a sitemap,
  // default the crawl type to "Sitemap-driven" — it's the higher-fidelity seed
  // when available. Only for a brand-new source (no exact/ancestor preset to
  // mirror) and only until the operator picks a type by hand. Deferred via a
  // 0ms timer to keep the state update out of the effect body.
  useEffect(() => {
    if (!sitemapAvailable) return;
    if (manualCrawlTypeEditRef.current || isEplatform || hasSourcePreset) return;
    if (crawlType === "sitemap") return;
    const handle = setTimeout(() => {
      setCrawlType("sitemap");
      if (depth === 0) setDepth(1);
    }, 0);
    return () => clearTimeout(handle);
  }, [sitemapAvailable, hasSourcePreset, isEplatform, crawlType, depth]);

  function useExistingSource(match: NonNullable<ScopeCheckResponse["sameModel"]["exact"]>) {
    setUrlInput(stripProtocol(match.url));
    setCrawlType(match.crawlType);
    setDepth(match.depth);
    setCrawlScope(match.crawlScope);
  }

  // Create a sub-scope into the chosen collection that reuses the ancestor
  // crawl's already-fetched pages under this URL — no second crawl.
  async function onCreateSubScope(parentCrawlSourceId: string) {
    if (!effectiveSlug) return;
    setSubmitting(true);
    try {
      const result = await createSubScopeAction(effectiveSlug, {
        parentCrawlSourceId,
        pathPrefix: fullUrl,
      });
      toast.success(tScope("ancestor.created", { count: result.backfilledPages }));
      close();
      router.push(`/collections/${effectiveSlug}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
    } finally {
      setSubmitting(false);
    }
  }

  // Reverse URL → muni lookup so the picker stays in sync when the operator
  // types the portal URL directly (skipping the dropdown). Debounced so each
  // keystroke doesn't trigger a server round-trip. Guarded by a ref to avoid
  // a feedback loop with `onMuniSelect` which sets urlInput programmatically.
  useEffect(() => {
    if (!isEplatform) return;
    if (!urlInput) return;
    if (skipNextUrlLookupRef.current) {
      skipNextUrlLookupRef.current = false;
      return;
    }
    let cancelled = false;
    const handle = setTimeout(async () => {
      try {
        const hit = await lookupMunicipalityByUrlAction(`https://${urlInput}`);
        if (cancelled || !hit) return;
        const found = munis.find((m) => muniKey(m) === muniKey(hit as MunicipalityClient));
        if (found && (!selectedMuni || muniKey(selectedMuni) !== muniKey(found))) {
          setSelectedMuni(found);
        }
      } catch {
        // ignore — URL might be a non-Swedish portal or malformed
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [isEplatform, urlInput, munis, selectedMuni]);

  function onMuniSelect(m: MunicipalityClient | null) {
    setSelectedMuni(m);
    if (m) {
      // Prefer a verified Open ePlatform portal; fall back to the
      // most-common candidate when the muni hasn't been probed (registry
      // generated with --skip-verify or muni doesn't run Open ePlatform).
      const portal = preferredPortalFor(m) ?? "";
      skipNextUrlLookupRef.current = true;
      setUrlInput(stripProtocol(portal));
      setManualUrlEdit(false);
    }
  }

  function onFeedTemplateSelect(tpl: FeedCatalogEntry | null) {
    setSelectedTemplate(tpl);
    if (tpl) {
      skipNextFeedLookupRef.current = true;
      setUrlInput(stripProtocol(tpl.feedUrl));
    }
  }

  function onCrawlEntrySelect(entry: CrawlCatalogEntry | null) {
    setSelectedCrawlEntry(entry);
    if (entry) {
      skipNextCrawlLookupRef.current = true;
      setUrlInput(stripProtocol(entry.seedUrl));
      setCrawlType(entry.crawlType);
      setDepth(entry.depth);
      setCrawlScope(entry.crawlScope);
      // The preset's settings are deliberate — stop the sitemap auto-default
      // and any ancestor preset from overriding them.
      manualCrawlTypeEditRef.current = true;
    }
  }

  // Reverse template lookup: keep the picker in sync when the operator pastes
  // a known feed URL directly. Pure client-side match (the registry is
  // bundled); guarded against the feedback loop with `onFeedTemplateSelect`.
  useEffect(() => {
    if (!isFeed || !urlInput) return;
    if (skipNextFeedLookupRef.current) {
      skipNextFeedLookupRef.current = false;
      return;
    }
    const handle = setTimeout(() => {
      const hit = findFeedTemplateByUrl(`https://${urlInput}`);
      if (hit) {
        if (!selectedTemplate || selectedTemplate.id !== hit.id) setSelectedTemplate(hit);
      } else if (selectedTemplate) {
        setSelectedTemplate(null);
      }
    }, 200);
    return () => clearTimeout(handle);
  }, [isFeed, urlInput, selectedTemplate]);

  // Same reverse lookup for the website catalog: keep the preset picker in
  // sync when the operator pastes a known seed URL directly.
  useEffect(() => {
    if (isEplatform || isFeed || !urlInput) return;
    if (skipNextCrawlLookupRef.current) {
      skipNextCrawlLookupRef.current = false;
      return;
    }
    const handle = setTimeout(() => {
      const hit = findCatalogEntryByUrl(`https://${urlInput}`);
      if (hit && hit.kind === "crawl") {
        if (!selectedCrawlEntry || selectedCrawlEntry.id !== hit.id) setSelectedCrawlEntry(hit);
      } else if (selectedCrawlEntry) {
        setSelectedCrawlEntry(null);
      }
    }, 200);
    return () => clearTimeout(handle);
  }, [isEplatform, isFeed, urlInput, selectedCrawlEntry]);

  // Feed resolution probe: resolve the entered URL to its actual feed (via
  // autodiscovery for page URLs) and report the feed title + item count. All
  // state updates run inside the timer to avoid synchronous cascading renders.
  useEffect(() => {
    const active = open && isFeed && urlIsValid;
    const controller = new AbortController();
    let cancelled = false;
    const handle = setTimeout(
      async () => {
        if (!active) {
          if (!cancelled) setFeedDetect({ kind: "idle" });
          return;
        }
        if (!cancelled) setFeedDetect({ kind: "loading" });
        try {
          const params = new URLSearchParams({ url: fullUrl });
          const res = await fetch(`/api/sources/feed-detect?${params.toString()}`, {
            signal: controller.signal,
            cache: "no-store",
          });
          if (!res.ok || cancelled) return;
          const data = (await res.json()) as
            | { found: false }
            | {
                found: true;
                feedUrl: string;
                title: string | null;
                itemCount: number;
                discovered: boolean;
              };
          if (!cancelled) setFeedDetect({ kind: "done", ...data });
        } catch (err) {
          if (err instanceof Error && err.name === "AbortError") return;
        }
      },
      active ? 500 : 0,
    );
    return () => {
      cancelled = true;
      clearTimeout(handle);
      controller.abort();
    };
  }, [fullUrl, open, isFeed, urlIsValid]);

  function onSourceKindChange(next: "website" | "eplatform" | "feed") {
    if (next === sourceKind) return;
    // The URL field means a different thing per kind (site URL vs portal URL vs
    // feed URL), and the muni/template pickers couple to it — clearing it on a
    // kind switch is cleaner than persisting a now-mismatched value per tab.
    setUrlInput("");
    setSelectedMuni(null);
    setSelectedTemplate(null);
    setManualUrlEdit(false);
    setPreview(null);
    setScopeState({ kind: "idle" });
    setSitemapDetect({ kind: "idle", status: "path" });
    setFeedDetect({ kind: "idle" });
    if (next === "eplatform") {
      onCrawlTypeChange("open_eplatform");
    } else if (next === "feed") {
      onCrawlTypeChange("feed");
    } else {
      // Back to a website source: reset to link-following and clear the manual
      // flag so the live sitemap probe can auto-flip to "Sitemap-driven" again.
      manualCrawlTypeEditRef.current = false;
      setCrawlType("crawl");
      setCrawlScope("path_prefix");
      if (depth === 0) setDepth(1);
    }
  }

  function onCrawlTypeChange(next: CrawlType) {
    manualCrawlTypeEditRef.current = true;
    setCrawlType(next);
    if (next === "open_eplatform" || next === "feed") {
      setDepth(0);
      setPreview(null);
    } else if (next === "crawl") {
      setCrawlScope("path_prefix");
      if (depth === 0) setDepth(1);
    } else if (depth === 0) {
      setDepth(1);
    }
  }

  async function onPreview() {
    if (isEplatform || isFeed) return;
    setPreviewing(true);
    setPreview(null);
    try {
      const result = await previewSourceAction({
        url: fullUrl,
        crawlType,
        depth,
        crawlScope,
        excludeUrlPatterns: parsePatternLines(excludePatternsText),
        maxSampleFetches: 30,
      });
      setPreview(result);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("previewFailed"));
    } finally {
      setPreviewing(false);
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!collectionDecided) {
      toast.error(t("noCollectionSelected"));
      return;
    }
    setSubmitting(true);
    try {
      const payload = {
        url: fullUrl,
        crawlType,
        // A picked feed template gives the source a friendly name; a manual
        // feed URL (or any other crawl type) falls back to the URL.
        name: isFeed && selectedTemplate ? selectedTemplate.label : undefined,
        // open-eplatform and feed don't walk a link graph — force depth=0 so the
        // schema's non-negative bound is satisfied and the value carries
        // no UI-driven meaning.
        depth: isEplatform || isFeed ? 0 : depth,
        crawlScope: crawlType === "crawl" ? crawlScope : "depth_limited",
        refreshIntervalMinutes: parseInterval(refreshIntervalText),
        autoRefresh,
        indexLinkedFiles,
        indexLinkedDatasets,
        excludeUrlPatterns: crawlType === "crawl" ? parsePatternLines(excludePatternsText) : [],
        maxRequestsPerMinute: isEplatform || isFeed ? null : parseOptionalRate(maxRpmText, 1, 600),
        requestDelaySeconds:
          isEplatform || isFeed ? null : parseOptionalRate(requestDelayText, 0, 300),
      };
      let sourceId: string | null = null;
      if (effectiveSlug) {
        const source = await createSourceAction(effectiveSlug, payload);
        sourceId = source.id;
      } else {
        const source = await createOrphanSourceAction(payload);
        sourceId = source.id;
      }
      let runQueued = false;
      if (effectiveSlug && runNow && sourceId) {
        try {
          await triggerRunAction(effectiveSlug, sourceId);
          runQueued = true;
        } catch (runErr) {
          toast.error(runErr instanceof Error ? runErr.message : t("toastRunFailed"));
        }
      }
      const toastKey = !effectiveSlug
        ? "toastSuccessOrphan"
        : runQueued
          ? "toastSuccessWithRun"
          : "toastSuccess";
      const detailHref = effectiveSlug
        ? `/crawls/${sourceId}?from=${encodeURIComponent(effectiveSlug)}`
        : `/crawls/${sourceId}`;
      toast.success(t(toastKey));
      close();
      router.push(detailHref);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
    } finally {
      setSubmitting(false);
    }
  }

  // The scope result to display (current or previous while loading)
  const displayResult =
    scopeState.kind === "ready"
      ? scopeState.result
      : scopeState.kind === "loading"
        ? (scopeState.previous ?? null)
        : null;

  // An ancestor crawl (same model) already covers this URL, and a target
  // collection is chosen → the sub-scope CTA is the default and the per-crawl
  // settings are gated behind an explicit "separate crawl" opt-in.
  const ancestorMatch =
    displayResult && !displayResult.sameModel.exact ? displayResult.sameModel.ancestor : null;
  // Only steer to a sub-scope when the ancestor isn't already linked to this
  // collection — if it is, the collection already covers the URL, so creating
  // a sub-scope would just error. Keep the separate-crawl form available.
  const steerToSubScope =
    !!ancestorMatch && !ancestorMatch.linkedHere && !!effectiveSlug && !isEplatform && !isFeed;
  const showCrawlSettings = !steerToSubScope || separateCrawl;
  const rootTypeLabel = ancestorMatch
    ? ancestorMatch.crawlType === "sitemap"
      ? t("crawlTypeSitemap")
      : ancestorMatch.crawlType === "open_eplatform"
        ? t("crawlTypeOpenEplatform")
        : t("crawlTypeFollowLinks")
    : "";
  // Whether the separate-crawl settings actually differ from the root's. The
  // form is preselected from the root, so an untouched form matches → a calm
  // notice; once something diverges (incl. toggling back) → a warning.
  const divergesFromRoot = ancestorMatch
    ? crawlType !== ancestorMatch.crawlType ||
      (crawlType === "crawl" &&
        (depth !== ancestorMatch.depth || crawlScope !== ancestorMatch.crawlScope)) ||
      (parseInterval(refreshIntervalText) ?? DEFAULT_REFRESH_MINUTES) !==
        ancestorMatch.refreshIntervalMinutes
    : false;

  // For a sitemap ancestor, count its in-prefix URLs (re-loading the sitemap)
  // so the offer reflects true coverage even when the parent is only partly
  // indexed — `pagesUnderPrefix` only counts already-fetched documents.
  const sitemapAncestorId =
    ancestorMatch && ancestorMatch.crawlType === "sitemap" ? ancestorMatch.id : null;
  useEffect(() => {
    let cancelled = false;
    const active = Boolean(sitemapAncestorId) && urlIsValid && open;
    // All state updates run inside the timer (never synchronously in the
    // effect body) to avoid cascading-render churn on each keystroke.
    const handle = setTimeout(
      async () => {
        if (!active || !sitemapAncestorId) {
          if (!cancelled) setSitemapCoverage({ kind: "idle" });
          return;
        }
        if (!cancelled) setSitemapCoverage({ kind: "loading" });
        try {
          const res = await sitemapCoverageAction(sitemapAncestorId, fullUrl);
          if (cancelled) return;
          setSitemapCoverage(
            res ? { kind: "ready", count: res.sitemapUrlsUnderPrefix } : { kind: "idle" },
          );
        } catch {
          if (!cancelled) setSitemapCoverage({ kind: "idle" });
        }
      },
      active ? 400 : 0,
    );
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [sitemapAncestorId, fullUrl, urlIsValid, open]);

  const modeTabs = showExistingTab ? (
    <div className="pt-2">
      <Tabs value={sourceMode} onValueChange={(v) => v && setSourceMode(v as "new" | "existing")}>
        <TabsList>
          <TabsTrigger value="new">{tExisting("tabNew")}</TabsTrigger>
          <TabsTrigger value="existing">{tExisting("tabExisting")}</TabsTrigger>
        </TabsList>
      </Tabs>
    </div>
  ) : null;

  return (
    <>
      {hideTrigger ? null : (
        <Button onClick={() => setDialogOpen(true)}>{openButtonLabel ?? t("webOpenButton")}</Button>
      )}
      <Dialog open={open} onOpenChange={(o) => (o ? setDialogOpen(o) : close())}>
        <DialogContent className="flex h-[min(90vh,760px)] max-h-[90vh] flex-col overflow-hidden p-0 sm:max-w-3xl">
          {showExistingTab && sourceMode === "existing" && collectionSlug ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <DialogHeader className="border-border border-b px-5 py-5 pr-12 md:px-7">
                <DialogTitle className="leading-tight">{t("webTitle")}</DialogTitle>
                <DialogDescription>{t("description")}</DialogDescription>
                {modeTabs}
              </DialogHeader>
              <ExistingSourcePicker
                collectionSlug={collectionSlug}
                onLinked={close}
                onCancel={close}
              />
            </div>
          ) : (
            <form onSubmit={onSubmit} className="grid min-h-0 flex-1 grid-rows-[auto_1fr_auto]">
              <DialogHeader className="border-border border-b px-5 py-5 pr-12 md:px-7">
                <DialogTitle className="leading-tight">{t("webTitle")}</DialogTitle>
                <DialogDescription>
                  {isEplatform
                    ? t("descriptionEplatform")
                    : isFeed
                      ? t("descriptionFeed")
                      : t("description")}
                </DialogDescription>
                {modeTabs}
              </DialogHeader>

              <div className="min-h-0 overflow-y-auto px-5 py-5 md:px-7 md:py-6">
                <div className="grid gap-8">
                  <SourceTypeCards value={sourceKind} onChange={onSourceKindChange} t={t} />

                  <FormSection title={t("sectionSource")} description={t("sectionSourceDetail")}>
                    {!collectionSlug ? (
                      <div className="grid gap-2">
                        <Label htmlFor="collection">{t("collectionLabel")}</Label>
                        <CollectionSelect
                          id="collection"
                          allowNone
                          value={pickedCollectionSlug}
                          onValueChange={setPickedCollectionSlug}
                          collections={collectionOptions}
                          onCollectionCreated={(c: CreatedCollection) =>
                            setCreatedCollections((prev) => [c, ...prev])
                          }
                          embeddingModels={embeddingModels}
                          defaultEmbeddingModelId={defaultEmbeddingModelId}
                        />
                      </div>
                    ) : null}
                    {activeModelName ? (
                      <div className="flex items-center gap-2">
                        <Badge variant="outline" className="font-mono text-[11px]">
                          {activeModelName}
                        </Badge>
                      </div>
                    ) : null}
                    {isEplatform ? (
                      <div className="grid gap-2">
                        <Label htmlFor="muni">{t("eplatformMuniLabel")}</Label>
                        <Combobox.Root
                          items={munis}
                          value={selectedMuni}
                          onValueChange={(m) => onMuniSelect(m as MunicipalityClient | null)}
                          itemToStringLabel={(m) => (m as MunicipalityClient).name}
                          isItemEqualToValue={(a, b) =>
                            muniKey(a as MunicipalityClient) === muniKey(b as MunicipalityClient)
                          }
                        >
                          <Combobox.Input
                            id="muni"
                            placeholder={
                              registryEmpty
                                ? t("eplatformMuniRegistryEmpty")
                                : t("eplatformMuniPlaceholder")
                            }
                            autoComplete="off"
                            disabled={registryEmpty}
                            className="border-border bg-background focus-visible:ring-brand-ring placeholder:text-muted-foreground flex h-9 w-full rounded-md border px-3 py-1 text-sm shadow-xs transition-colors focus-visible:ring-[3px] focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                          />
                          <Combobox.Portal>
                            <Combobox.Positioner sideOffset={4} className="z-60 w-(--anchor-width)">
                              <Combobox.Popup className="border-border bg-popover text-popover-foreground max-h-60 overflow-y-auto rounded-md border text-sm shadow-md">
                                <Combobox.List className="grid">
                                  {(item: unknown) => {
                                    const m = item as MunicipalityClient;
                                    return (
                                      <Combobox.Item
                                        key={muniKey(m)}
                                        value={m}
                                        className="data-highlighted:bg-muted flex cursor-pointer flex-col items-start gap-0.5 px-3 py-2 outline-none"
                                      >
                                        <div className="flex w-full items-center justify-between gap-2">
                                          <span className="font-medium">{m.name}</span>
                                          <Combobox.ItemIndicator>
                                            <Check className="size-3" />
                                          </Combobox.ItemIndicator>
                                        </div>
                                        {m.portalCandidates[0] ? (
                                          <span className="text-muted-foreground font-mono text-xs">
                                            {m.portalCandidates[0]}
                                          </span>
                                        ) : null}
                                      </Combobox.Item>
                                    );
                                  }}
                                </Combobox.List>
                                <Combobox.Empty className="text-muted-foreground px-3 py-2 text-xs">
                                  {t("eplatformMuniNoMatches")}
                                </Combobox.Empty>
                              </Combobox.Popup>
                            </Combobox.Positioner>
                          </Combobox.Portal>
                        </Combobox.Root>
                        {registryEmpty ? (
                          <p className="text-muted-foreground text-xs">
                            {t("eplatformMuniRegistryHelp")}
                          </p>
                        ) : null}
                      </div>
                    ) : null}

                    {isFeed ? (
                      <div className="grid gap-2">
                        <Label htmlFor="feedTemplate">{t("feedTemplateLabel")}</Label>
                        <Combobox.Root
                          items={feedTemplates}
                          value={selectedTemplate}
                          onValueChange={(tpl) =>
                            onFeedTemplateSelect(tpl as FeedCatalogEntry | null)
                          }
                          itemToStringLabel={(tpl) => (tpl as FeedCatalogEntry).label}
                          isItemEqualToValue={(a, b) =>
                            (a as FeedCatalogEntry).id === (b as FeedCatalogEntry).id
                          }
                        >
                          <Combobox.Input
                            id="feedTemplate"
                            placeholder={t("feedTemplatePlaceholder")}
                            autoComplete="off"
                            className="border-border bg-background focus-visible:ring-brand-ring placeholder:text-muted-foreground flex h-9 w-full rounded-md border px-3 py-1 text-sm shadow-xs transition-colors focus-visible:ring-[3px] focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                          />
                          <Combobox.Portal>
                            <Combobox.Positioner sideOffset={4} className="z-60 w-(--anchor-width)">
                              <Combobox.Popup className="border-border bg-popover text-popover-foreground max-h-60 overflow-y-auto rounded-md border text-sm shadow-md">
                                <Combobox.List className="grid">
                                  {(item: unknown) => {
                                    const tpl = item as FeedCatalogEntry;
                                    return (
                                      <Combobox.Item
                                        key={tpl.id}
                                        value={tpl}
                                        className="data-highlighted:bg-muted flex cursor-pointer flex-col items-start gap-0.5 px-3 py-2 outline-none"
                                      >
                                        <div className="flex w-full items-center justify-between gap-2">
                                          <span className="font-medium">{tpl.label}</span>
                                          <Combobox.ItemIndicator>
                                            <Check className="size-3" />
                                          </Combobox.ItemIndicator>
                                        </div>
                                        <span className="text-muted-foreground text-xs">
                                          {tpl.description}
                                        </span>
                                      </Combobox.Item>
                                    );
                                  }}
                                </Combobox.List>
                                <Combobox.Empty className="text-muted-foreground px-3 py-2 text-xs">
                                  {t("feedTemplateNoMatches")}
                                </Combobox.Empty>
                              </Combobox.Popup>
                            </Combobox.Positioner>
                          </Combobox.Portal>
                        </Combobox.Root>
                        <p className="text-muted-foreground text-xs">{t("feedTemplateHint")}</p>
                      </div>
                    ) : null}

                    {!isEplatform && !isFeed && crawlCatalog.length > 0 ? (
                      <div className="grid gap-2">
                        <Label htmlFor="crawlCatalog">{t("catalog.label")}</Label>
                        {crawlSectors.length > 1 ? (
                          <div
                            role="group"
                            aria-label={t("catalog.sectorFilterAria")}
                            className="flex flex-wrap gap-1.5"
                          >
                            <Button
                              type="button"
                              size="sm"
                              variant={crawlSectorFilter === null ? "secondary" : "ghost"}
                              aria-pressed={crawlSectorFilter === null}
                              onClick={() => setCrawlSectorFilter(null)}
                            >
                              {t("catalog.sectorAll")}
                            </Button>
                            {crawlSectors.map((sector) => (
                              <Button
                                key={sector}
                                type="button"
                                size="sm"
                                variant={crawlSectorFilter === sector ? "secondary" : "ghost"}
                                aria-pressed={crawlSectorFilter === sector}
                                onClick={() =>
                                  setCrawlSectorFilter((prev) => (prev === sector ? null : sector))
                                }
                              >
                                {t(`catalog.sector.${sector}`)}
                              </Button>
                            ))}
                          </div>
                        ) : null}
                        <Combobox.Root
                          items={filteredCrawlCatalog}
                          value={selectedCrawlEntry}
                          onValueChange={(entry) =>
                            onCrawlEntrySelect(entry as CrawlCatalogEntry | null)
                          }
                          itemToStringLabel={(entry) => (entry as CrawlCatalogEntry).label}
                          isItemEqualToValue={(a, b) =>
                            (a as CrawlCatalogEntry).id === (b as CrawlCatalogEntry).id
                          }
                        >
                          <Combobox.Input
                            id="crawlCatalog"
                            placeholder={t("catalog.placeholder")}
                            autoComplete="off"
                            className="border-border bg-background focus-visible:ring-brand-ring placeholder:text-muted-foreground flex h-9 w-full rounded-md border px-3 py-1 text-sm shadow-xs transition-colors focus-visible:ring-[3px] focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                          />
                          <Combobox.Portal>
                            <Combobox.Positioner sideOffset={4} className="z-60 w-(--anchor-width)">
                              <Combobox.Popup className="border-border bg-popover text-popover-foreground max-h-60 overflow-y-auto rounded-md border text-sm shadow-md">
                                <Combobox.List className="grid">
                                  {(item: unknown) => {
                                    const entry = item as CrawlCatalogEntry;
                                    return (
                                      <Combobox.Item
                                        key={entry.id}
                                        value={entry}
                                        className="data-highlighted:bg-muted flex cursor-pointer flex-col items-start gap-0.5 px-3 py-2 outline-none"
                                      >
                                        <div className="flex w-full items-center justify-between gap-2">
                                          <span className="font-medium">{entry.label}</span>
                                          <Combobox.ItemIndicator>
                                            <Check className="size-3" />
                                          </Combobox.ItemIndicator>
                                        </div>
                                        <span className="text-muted-foreground text-xs">
                                          {entry.description}
                                        </span>
                                      </Combobox.Item>
                                    );
                                  }}
                                </Combobox.List>
                                <Combobox.Empty className="text-muted-foreground px-3 py-2 text-xs">
                                  {t("catalog.noMatches")}
                                </Combobox.Empty>
                              </Combobox.Popup>
                            </Combobox.Positioner>
                          </Combobox.Portal>
                        </Combobox.Root>
                        <p className="text-muted-foreground text-xs">{t("catalog.hint")}</p>
                      </div>
                    ) : null}

                    <SourceUrlField
                      id="url"
                      required
                      label={
                        isEplatform
                          ? t("eplatformPortalLabel")
                          : isFeed
                            ? t("feedUrlLabel")
                            : tFields("urlLabel")
                      }
                      placeholder={
                        isEplatform
                          ? t("eplatformPortalPlaceholder")
                          : isFeed
                            ? t("feedUrlPlaceholder")
                            : tFields("urlPlaceholder")
                      }
                      value={urlInput}
                      onChange={(stripped) => {
                        setUrlInput(stripped);
                        if (isEplatform) setManualUrlEdit(true);
                      }}
                      rightSlot={
                        !isEplatform && !isFeed ? (
                          <Button
                            type="button"
                            variant="outline"
                            onClick={onPreview}
                            disabled={!urlInput || previewing}
                          >
                            {previewing ? t("previewing") : t("previewButton")}
                          </Button>
                        ) : undefined
                      }
                      helpText={
                        isEplatform
                          ? manualUrlEdit
                            ? t("eplatformPortalManualHelp")
                            : t("eplatformPortalDefaultHelp")
                          : isFeed
                            ? t("feedUrlHelp")
                            : undefined
                      }
                    />

                    {isFeed && urlIsValid ? <FeedDetectBanner state={feedDetect} t={t} /> : null}

                    {urlIsValid && !isEplatform && !isFeed ? (
                      <ScopeBanner
                        state={scopeState}
                        displayResult={displayResult}
                        tScope={tScope}
                        onUseExisting={useExistingSource}
                        onCreateSubScope={onCreateSubScope}
                        submitting={submitting}
                        sitemapCoverage={sitemapCoverage}
                        effectiveSlug={effectiveSlug}
                      />
                    ) : null}

                    {preview ? <PreviewAlert preview={preview} tPreview={tPreview} /> : null}
                  </FormSection>

                  {steerToSubScope && !separateCrawl ? (
                    <button
                      type="button"
                      onClick={() => setSeparateCrawl(true)}
                      className="text-muted-foreground hover:text-foreground flex w-fit items-center gap-1 text-sm"
                    >
                      <ChevronRight className="size-4" />
                      {t("separateCrawlToggle")}
                    </button>
                  ) : null}

                  {showCrawlSettings && ancestorMatch ? (
                    divergesFromRoot ? (
                      <Alert>
                        <TriangleAlert className="size-4" />
                        <AlertDescription className="text-xs">
                          {t("separateCrawlDivergence", { rootType: rootTypeLabel })}
                        </AlertDescription>
                      </Alert>
                    ) : (
                      <Alert>
                        <Info className="size-4" />
                        <AlertDescription className="text-xs">
                          {t("separateCrawlMatch", { rootType: rootTypeLabel })}
                        </AlertDescription>
                      </Alert>
                    )
                  ) : null}

                  {showCrawlSettings ? (
                    <>
                      <FormSection title={t("sectionIndexing")}>
                        {sourceKind === "website" ? (
                          <CrawlScopeFields
                            crawlType={crawlType}
                            onCrawlTypeChange={onCrawlTypeChange}
                            crawlScope={crawlScope}
                            onCrawlScopeChange={(next) => {
                              manualCrawlTypeEditRef.current = true;
                              setCrawlScope(next);
                            }}
                            depth={depth}
                            onDepthChange={(next) => {
                              manualCrawlTypeEditRef.current = true;
                              setDepth(next);
                            }}
                            crawlTypeDisabled={sitemapChecking}
                            sitemapOptionDisabled={sitemapDisabled}
                            hint={
                              sitemapChecking ? (
                                <p className="text-muted-foreground flex max-w-2xl items-center gap-1.5 text-[11px]">
                                  <Loader2 className="size-3 animate-spin" />
                                  {t("crawlTypeSitemapChecking")}
                                </p>
                              ) : sitemapAvailable ? (
                                <p className="text-muted-foreground flex max-w-2xl items-center gap-1.5 text-[11px]">
                                  <Check className="size-3 text-emerald-600" />
                                  {t("crawlTypeSitemapFound")}
                                </p>
                              ) : sitemapDisabled ? (
                                <p className="text-muted-foreground max-w-2xl text-[11px]">
                                  {t("crawlTypeSitemapUnavailable")}
                                </p>
                              ) : sitemapUnreachable ? (
                                <p className="text-muted-foreground max-w-2xl text-[11px]">
                                  {t("crawlTypeSitemapUnreachable")}
                                </p>
                              ) : null
                            }
                          />
                        ) : null}

                        <IndexingSettingsFields
                          crawlType={crawlType}
                          excludePatternsText={excludePatternsText}
                          onExcludePatternsChange={setExcludePatternsText}
                          autoRefresh={autoRefresh}
                          onAutoRefreshChange={setAutoRefresh}
                          refreshIntervalText={refreshIntervalText}
                          onRefreshIntervalChange={setRefreshIntervalText}
                          maxRpmText={maxRpmText}
                          onMaxRpmChange={setMaxRpmText}
                          requestDelayText={requestDelayText}
                          onRequestDelayChange={setRequestDelayText}
                        />
                      </FormSection>

                      <FormSection title={t("sectionOptions")}>
                        <IndexLinkedFilesField
                          checked={indexLinkedFiles}
                          onChange={setIndexLinkedFiles}
                          label={isFeed ? tFields("indexLinkedDocsFeedLabel") : undefined}
                          helpText={isFeed ? tFields("indexLinkedDocsFeedHelp") : undefined}
                        />

                        <IndexLinkedDatasetsField
                          checked={indexLinkedDatasets}
                          onChange={setIndexLinkedDatasets}
                        />

                        {isOrphanMode ? (
                          <p className="text-muted-foreground text-[12px]">{t("orphanHelp")}</p>
                        ) : (
                          <div className="flex items-center gap-2">
                            <Checkbox
                              id="runNow"
                              checked={runNow}
                              onCheckedChange={(checked) => setRunNow(checked === true)}
                            />
                            <Label htmlFor="runNow" className="cursor-pointer">
                              {t("runNowLabel")}
                            </Label>
                          </div>
                        )}
                      </FormSection>
                    </>
                  ) : null}
                </div>
              </div>

              <div className="bg-muted/50 border-border flex flex-col-reverse gap-2 border-t p-4 sm:flex-row sm:justify-between">
                <Button type="button" variant="ghost" onClick={close}>
                  {tCommon("cancel")}
                </Button>
                {showCrawlSettings ? (
                  <Button type="submit" disabled={submitting || !collectionDecided || !urlInput}>
                    {submitting
                      ? t("submitting")
                      : hasExactMatch
                        ? t("submitAddExisting")
                        : t("submit")}
                  </Button>
                ) : null}
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function FormSection({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-4">
      <div className="grid gap-1">
        <h3 className="text-sm font-medium tracking-[-0.005em]">{title}</h3>
        {description ? (
          <p className="text-muted-foreground max-w-2xl text-[12px] leading-relaxed">
            {description}
          </p>
        ) : null}
      </div>
      <div className="grid gap-4">{children}</div>
    </section>
  );
}

type SourceKind = "website" | "eplatform" | "feed";

/**
 * Top-level source-kind picker: a 3-up grid of selectable cards. The kind a
 * web source is (a crawled website, an Open ePlatform e-service portal, or an
 * RSS/Atom feed) reshapes the whole form, so it's the first decision — not a
 * select buried in the indexing settings. Crawl-vs-sitemap stays a website
 * nuance chosen further down.
 */
function SourceTypeCards({
  value,
  onChange,
  t,
}: {
  value: SourceKind;
  onChange: (next: SourceKind) => void;
  t: ReturnType<typeof useTranslations>;
}) {
  const options: { kind: SourceKind; icon: typeof Globe; title: string; desc: string }[] = [
    {
      kind: "website",
      icon: Globe,
      title: t("sourceTypeWebsiteTitle"),
      desc: t("sourceTypeWebsiteDesc"),
    },
    {
      kind: "eplatform",
      icon: Landmark,
      title: t("sourceTypeEplatformTitle"),
      desc: t("sourceTypeEplatformDesc"),
    },
    { kind: "feed", icon: Rss, title: t("sourceTypeFeedTitle"), desc: t("sourceTypeFeedDesc") },
  ];

  return (
    <div role="radiogroup" aria-label={t("sourceKindLabel")} className="grid gap-2 sm:grid-cols-3">
      {options.map(({ kind, icon: Icon, title, desc }) => {
        const selected = value === kind;
        return (
          <button
            key={kind}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(kind)}
            className={`focus-visible:ring-brand-ring flex flex-col items-start gap-2 rounded-lg border p-3 text-left transition-colors focus-visible:ring-[3px] focus-visible:outline-none ${
              selected
                ? "border-primary ring-primary bg-primary/5 ring-1"
                : "border-border hover:bg-muted/50"
            }`}
          >
            <Icon className="size-4 shrink-0" strokeWidth={1.75} />
            <span className="grid gap-0.5">
              <span className="text-sm font-medium">{title}</span>
              <span className="text-muted-foreground text-xs">{desc}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

function FeedDetectBanner({
  state,
  t,
}: {
  state:
    | { kind: "idle" }
    | { kind: "loading" }
    | { kind: "done"; found: false }
    | {
        kind: "done";
        found: true;
        feedUrl: string;
        title: string | null;
        itemCount: number;
        discovered: boolean;
      };
  t: ReturnType<typeof useTranslations>;
}) {
  if (state.kind === "idle") return null;
  if (state.kind === "loading") {
    return (
      <div className="text-muted-foreground flex items-center gap-2 text-xs">
        <Loader2 className="size-3 animate-spin" />
        {t("feedDetectChecking")}
      </div>
    );
  }
  if (!state.found) {
    return (
      <Alert>
        <TriangleAlert className="size-4" />
        <AlertDescription className="text-xs">{t("feedDetectNone")}</AlertDescription>
      </Alert>
    );
  }
  const title = state.title ?? state.feedUrl;
  return (
    <Alert>
      <Check className="size-4 text-emerald-600" />
      <AlertDescription className="grid gap-1 text-xs">
        <p>
          {state.discovered
            ? t("feedDetectDiscovered", { title, count: state.itemCount })
            : t("feedDetectFound", { title, count: state.itemCount })}
        </p>
        {state.discovered ? (
          <span className="text-muted-foreground font-mono break-all">{state.feedUrl}</span>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

function PreviewAlert({
  preview,
  tPreview,
}: {
  preview: PreviewResult;
  tPreview: ReturnType<typeof useTranslations>;
}) {
  return (
    <Alert>
      <AlertDescription className="grid gap-1 text-xs">
        <div>
          <span className="text-muted-foreground">{tPreview("seedLabel")}</span>{" "}
          {preview.seed.reachable ? (
            <Badge variant="secondary">
              {tPreview("seedStatus", { status: preview.seed.httpStatus ?? "" })}
            </Badge>
          ) : (
            <Badge variant="destructive">{tPreview("seedUnreachable")}</Badge>
          )}
        </div>
        <div>
          <span className="text-muted-foreground">{tPreview("robotsLabel")}</span>{" "}
          {preview.robotsTxt.found ? (
            preview.robotsTxt.allowsSeed ? (
              <Badge variant="secondary">{tPreview("robotsAllows")}</Badge>
            ) : (
              <Badge variant="destructive">{tPreview("robotsDisallows")}</Badge>
            )
          ) : (
            <Badge variant="outline">{tPreview("robotsNotFound")}</Badge>
          )}
        </div>
        <div>
          <span className="text-muted-foreground">{tPreview("sitemapLabel")}</span>{" "}
          {preview.sitemap.found
            ? tPreview("sitemapFound", {
                inScope: preview.sitemap.urlCount,
                total: preview.sitemap.totalUrlsInSitemap,
              })
            : tPreview("sitemapNotFound")}
        </div>
        <div>
          <span className="text-muted-foreground">{tPreview("sampleLabel")}</span>{" "}
          {tPreview("sampleResult", {
            discovered: preview.sampleCrawl.urlsDiscovered,
            fetched: preview.sampleCrawl.pagesFetched,
          })}
          {preview.sampleCrawl.hitCap ? tPreview("sampleCapHit") : ""}
        </div>
        {preview.warnings.length > 0 ? (
          <div className="mt-2">
            <span className="text-muted-foreground">{tPreview("warningsLabel")}</span>
            <ul className="ml-4 list-disc">
              {preview.warnings.map((w) => (
                <li key={w} className="font-mono">
                  {w}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

function ScopeBanner({
  state,
  displayResult,
  tScope,
  onUseExisting,
  onCreateSubScope,
  submitting,
  sitemapCoverage,
  effectiveSlug,
}: {
  state: ScopeState;
  displayResult: ScopeCheckResponse | null;
  tScope: ReturnType<typeof useTranslations>;
  onUseExisting: (match: NonNullable<ScopeCheckResponse["sameModel"]["exact"]>) => void;
  onCreateSubScope: (parentCrawlSourceId: string) => void;
  submitting: boolean;
  sitemapCoverage: { kind: "idle" } | { kind: "loading" } | { kind: "ready"; count: number };
  effectiveSlug: string | null;
}) {
  if (state.kind === "idle") return null;

  const isLoading = state.kind === "loading";
  const result = displayResult;

  if (!result && isLoading) {
    return (
      <div className="text-muted-foreground flex items-center gap-2 text-xs">
        <Loader2 className="size-3 animate-spin" />
        {tScope("loading")}
      </div>
    );
  }

  if (!result) return null;

  const { sameModel, otherModels } = result;
  const hasAnySameModel =
    !!sameModel.exact || sameModel.ancestor || sameModel.descendants.length > 0;
  const hasAnyOtherModel = otherModels.matches.length > 0;

  if (!hasAnySameModel && !hasAnyOtherModel && sameModel.pagesUnderPrefix === 0) {
    return (
      <Alert className={isLoading ? "opacity-60" : undefined}>
        <Info className="size-4" />
        <AlertDescription className="text-xs">{tScope("fresh")}</AlertDescription>
      </Alert>
    );
  }

  return (
    <div className={`grid gap-1.5 ${isLoading ? "opacity-60" : ""}`}>
      {/* Exact match — same model */}
      {sameModel.exact ? (
        <Alert>
          <Info className="size-4" />
          <AlertDescription className="grid gap-1 text-xs">
            <p>
              {sameModel.exact.linkedHere ? tScope("exact.alreadyLinked") : tScope("exact.title")}
            </p>
            <div className="flex items-center gap-1">
              <Badge variant="outline">{sameModel.exact.crawlType}</Badge>
              <Badge variant="outline">
                {tScope("depthBadge", { depth: sameModel.exact.depth })}
              </Badge>
              <Badge variant="secondary">
                {tScope("pagesBadge", { count: sameModel.exact.pagesIndexed })}
              </Badge>
            </div>
            {!sameModel.exact.linkedHere && effectiveSlug ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="w-fit"
                onClick={() => onUseExisting(sameModel.exact!)}
              >
                {tScope("exact.cta")}
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Ancestor — same model (existing source covers the new URL) */}
      {!sameModel.exact && sameModel.ancestor ? (
        <Alert>
          <Info className="size-4" />
          <AlertDescription className="grid gap-1 text-xs">
            <p>
              {tScope("ancestor.title", {
                url: sameModel.ancestor.url,
                pages: sameModel.pagesUnderPrefix,
              })}
            </p>
            <div className="flex items-center gap-1">
              <Badge variant="outline">{sameModel.ancestor.crawlType}</Badge>
              <Badge variant="outline">
                {tScope("depthBadge", { depth: sameModel.ancestor.depth })}
              </Badge>
              <Badge variant="secondary">
                {tScope("pagesBadge", { count: sameModel.ancestor.pagesIndexed })}
              </Badge>
            </div>
            {effectiveSlug && sameModel.ancestor.linkedHere ? (
              <p className="text-muted-foreground">{tScope("ancestor.alreadyLinkedHere")}</p>
            ) : (
              <>
                {sitemapCoverage.kind === "loading" ? (
                  <p className="text-muted-foreground">{tScope("ancestor.sitemapCounting")}</p>
                ) : sitemapCoverage.kind === "ready" ? (
                  <p className="text-muted-foreground">
                    {tScope("ancestor.sitemapCoverage", {
                      count: sitemapCoverage.count,
                      indexed: sameModel.pagesUnderPrefix,
                    })}
                  </p>
                ) : null}
                {effectiveSlug ? (
                  <Button
                    type="button"
                    size="sm"
                    className="w-fit"
                    disabled={submitting}
                    onClick={() => onCreateSubScope(sameModel.ancestor!.id)}
                  >
                    {tScope("ancestor.cta")}
                  </Button>
                ) : null}
              </>
            )}
            <Link
              href={`/crawls/${sameModel.ancestor.id}`}
              className="text-primary inline-flex items-center gap-1 text-xs hover:underline"
            >
              {tScope("ancestor.openSource")}
              <ExternalLink className="size-3" />
            </Link>
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Descendants — same model (new URL is broader than existing sources) */}
      {sameModel.descendants.length > 0 ? (
        <Alert>
          <TriangleAlert className="size-4" />
          <AlertDescription className="grid gap-1 text-xs">
            <p>{tScope("descendants.title", { count: sameModel.descendants.length })}</p>
            <div className="grid gap-1">
              {sameModel.descendants.map((d) => (
                <div key={d.id} className="flex items-center gap-1">
                  <span className="font-mono text-[11px]">{d.url}</span>
                  <Badge variant="outline" className="text-[10px]">
                    {tScope("pagesBadge", { count: d.pagesIndexed })}
                  </Badge>
                </div>
              ))}
            </div>
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Other model matches */}
      {hasAnyOtherModel ? (
        <Alert>
          <TriangleAlert className="size-4" />
          <AlertDescription className="grid gap-1 text-xs">
            <p>
              {tScope("otherModel.title", {
                models: [...new Set(otherModels.matches.map((m) => m.embeddingModelName))].join(
                  ", ",
                ),
                targetModel: result.targetModel?.name ?? "",
              })}
            </p>
            <p className="text-muted-foreground">{tScope("otherModel.body")}</p>
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Fresh with pages from other paths */}
      {!hasAnySameModel && !hasAnyOtherModel && sameModel.pagesUnderPrefix > 0 ? (
        <Alert>
          <Info className="size-4" />
          <AlertDescription className="text-xs">
            {tScope("pagesExist", { count: sameModel.pagesUnderPrefix })}
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}
