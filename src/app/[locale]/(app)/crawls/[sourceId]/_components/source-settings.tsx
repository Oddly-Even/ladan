"use client";

import { useState, useTransition } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  CrawlScopeFields,
  IndexingSettingsFields,
  IndexLinkedDatasetsField,
  IndexLinkedFilesField,
  type CrawlScope,
  type CrawlType,
} from "../../../_components/crawl-config-fields";
import {
  MAX_REFRESH_MINUTES,
  MAX_REQUEST_DELAY_SECONDS,
  MAX_RPM,
  MIN_REFRESH_MINUTES,
  parseOptionalRate,
  parsePatternLines,
} from "@/lib/crawl-config-form";
import { triggerRunAction, updateSourceAction } from "@/app/actions/sources";

type Props = {
  sourceId: string;
  /**
   * Slug of the collection used for audit-log + revalidate scope when saving.
   * Null when this source has zero collection links — in that case the form
   * is read-only because every save mutation routes through a collection.
   */
  collectionSlug: string | null;
  initial: {
    url: string;
    crawlType: "crawl" | "sitemap" | "open_eplatform" | "feed" | "dcat";
    depth: number;
    crawlScope: "depth_limited" | "path_prefix";
    refreshIntervalMinutes: number;
    autoRefresh: boolean;
    httpAuthUser: string | null;
    indexLinkedFiles: boolean;
    indexLinkedDatasets: boolean;
    excludeUrlPatterns: string[];
    maxRequestsPerMinute: number | null;
    requestDelaySeconds: number | null;
  };
};

/**
 * The full edit surface for a CrawlSource — replaces the old modal dialog.
 * One card on the Source detail page with url, crawl type, depth, refresh
 * cadence, and HTTP basic-auth. A single Save button submits a diff to
 * `updateSourceAction`, which audits the change and revalidates the
 * collection page.
 */
export function SourceSettings({ sourceId, collectionSlug, initial }: Props) {
  const t = useTranslations("Sources.detail.settings");
  const tFields = useTranslations("CrawlConfig");
  const router = useRouter();
  // Open ePlatform sources can't be reclassified from this surface — the
  // crawl type is locked and `depth` doesn't apply (the eplatform runner
  // walks the catalog API, not a link graph). State still includes the
  // value so the diff/patch logic stays uniform across types.
  const isEplatform = initial.crawlType === "open_eplatform";
  const isFeed = initial.crawlType === "feed";
  // Neither e-platform nor feed sources can be reclassified into a link-graph
  // crawl from this surface — the runner is a different shape.
  const lockType = isEplatform || isFeed;
  const [crawlType, setCrawlType] = useState<CrawlType>(initial.crawlType);
  const [depth, setDepth] = useState(initial.depth);
  const [crawlScope, setCrawlScope] = useState<CrawlScope>(initial.crawlScope);
  const [refreshIntervalText, setRefreshIntervalText] = useState(
    String(initial.refreshIntervalMinutes),
  );
  const [autoRefresh, setAutoRefresh] = useState(initial.autoRefresh);
  const [indexLinkedFiles, setIndexLinkedFiles] = useState(initial.indexLinkedFiles);
  const [indexLinkedDatasets, setIndexLinkedDatasets] = useState(initial.indexLinkedDatasets);
  const initialExcludeText = initial.excludeUrlPatterns.join("\n");
  const [excludePatternsText, setExcludePatternsText] = useState(initialExcludeText);
  const [maxRpmText, setMaxRpmText] = useState(
    initial.maxRequestsPerMinute === null ? "" : String(initial.maxRequestsPerMinute),
  );
  const [requestDelayText, setRequestDelayText] = useState(
    initial.requestDelaySeconds === null ? "" : String(initial.requestDelaySeconds),
  );
  const initialHasAuth = !!initial.httpAuthUser;
  const [authMode, setAuthMode] = useState<"keep" | "clear" | "replace">("keep");
  const [authUser, setAuthUser] = useState(initial.httpAuthUser ?? "");
  const [authPassword, setAuthPassword] = useState("");
  const [pending, startTransition] = useTransition();

  const nextMaxRpm = parseOptionalRate(maxRpmText, 1, MAX_RPM);
  const nextRequestDelay = parseOptionalRate(requestDelayText, 0, MAX_REQUEST_DELAY_SECONDS);
  const nextCadence = Number.parseInt(refreshIntervalText, 10);

  const dirty =
    crawlType !== initial.crawlType ||
    depth !== initial.depth ||
    crawlScope !== initial.crawlScope ||
    autoRefresh !== initial.autoRefresh ||
    (autoRefresh && nextCadence !== initial.refreshIntervalMinutes) ||
    indexLinkedFiles !== initial.indexLinkedFiles ||
    indexLinkedDatasets !== initial.indexLinkedDatasets ||
    excludePatternsText !== initialExcludeText ||
    nextMaxRpm !== initial.maxRequestsPerMinute ||
    nextRequestDelay !== initial.requestDelaySeconds ||
    authMode !== "keep";

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!collectionSlug) {
      toast.error(t("noCollection"));
      return;
    }
    if (!dirty) return;
    // Cadence only matters for scheduled sources; a manual source ignores it.
    if (
      autoRefresh &&
      (!Number.isFinite(nextCadence) ||
        nextCadence < MIN_REFRESH_MINUTES ||
        nextCadence > MAX_REFRESH_MINUTES)
    ) {
      toast.error(t("cadenceOutOfRange", { min: MIN_REFRESH_MINUTES, max: MAX_REFRESH_MINUTES }));
      return;
    }
    const patch: Record<string, unknown> = {};
    if (crawlType !== initial.crawlType) patch.crawlType = crawlType;
    if (depth !== initial.depth) patch.depth = depth;
    if (crawlScope !== initial.crawlScope) patch.crawlScope = crawlScope;
    if (autoRefresh !== initial.autoRefresh) patch.autoRefresh = autoRefresh;
    if (autoRefresh && nextCadence !== initial.refreshIntervalMinutes) {
      patch.refreshIntervalMinutes = nextCadence;
    }
    if (indexLinkedFiles !== initial.indexLinkedFiles) patch.indexLinkedFiles = indexLinkedFiles;
    if (indexLinkedDatasets !== initial.indexLinkedDatasets) {
      patch.indexLinkedDatasets = indexLinkedDatasets;
    }
    if (excludePatternsText !== initialExcludeText) {
      patch.excludeUrlPatterns = parsePatternLines(excludePatternsText);
    }
    if (nextMaxRpm !== initial.maxRequestsPerMinute) patch.maxRequestsPerMinute = nextMaxRpm;
    if (nextRequestDelay !== initial.requestDelaySeconds) {
      patch.requestDelaySeconds = nextRequestDelay;
    }
    if (authMode === "clear") patch.httpAuth = null;
    if (authMode === "replace") patch.httpAuth = { user: authUser, password: authPassword };

    startTransition(async () => {
      try {
        await updateSourceAction(collectionSlug, sourceId, patch);
        setAuthMode("keep");
        setAuthPassword("");
        router.refresh();
        toast.success(t("saved"), {
          description: t("savedHint"),
          action: {
            label: t("recrawlNow"),
            onClick: async () => {
              try {
                await triggerRunAction(collectionSlug!, sourceId);
                toast.success(t("recrawlQueued"));
                router.refresh();
              } catch {
                toast.error(t("recrawlFailed"));
              }
            },
          },
        });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("saveFailed"));
      }
    });
  }

  function onCrawlTypeChange(next: CrawlType) {
    setCrawlType(next);
    if (next === "crawl" && crawlType !== "crawl") setCrawlScope("path_prefix");
  }

  return (
    <Card className="mb-6">
      <form onSubmit={onSubmit} className="grid gap-4 px-4 py-4">
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("title")}</h2>

        <div className="grid gap-1.5">
          <Label htmlFor="src-url">{tFields("urlLabel")}</Label>
          <Input id="src-url" type="url" value={initial.url} disabled />
        </div>

        {lockType ? (
          <div className="text-muted-foreground text-xs">
            {isFeed ? t("feedLocked") : t("eplatformLocked")}
          </div>
        ) : (
          <CrawlScopeFields
            crawlType={crawlType}
            onCrawlTypeChange={onCrawlTypeChange}
            crawlScope={crawlScope}
            onCrawlScopeChange={setCrawlScope}
            depth={depth}
            onDepthChange={setDepth}
            disabled={pending || !collectionSlug}
            className="grid grid-cols-1 gap-3 sm:grid-cols-3"
          />
        )}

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
          disabled={pending || !collectionSlug}
        />

        <IndexLinkedFilesField
          checked={indexLinkedFiles}
          onChange={setIndexLinkedFiles}
          showHelp
          label={isFeed ? tFields("indexLinkedDocsFeedLabel") : undefined}
          helpText={isFeed ? tFields("indexLinkedDocsFeedHelp") : undefined}
          disabled={pending || !collectionSlug}
        />

        <IndexLinkedDatasetsField
          checked={indexLinkedDatasets}
          onChange={setIndexLinkedDatasets}
          disabled={pending || !collectionSlug}
        />

        <div className="grid gap-1.5">
          <Label htmlFor="src-authMode">{t("authLabel")}</Label>
          <Select
            value={authMode}
            onValueChange={(v) => v && setAuthMode(v as "keep" | "clear" | "replace")}
            disabled={pending || !collectionSlug}
          >
            <SelectTrigger id="src-authMode">
              <SelectValue>
                {(value: unknown) => {
                  if (value === "clear") return t("authClear");
                  if (value === "replace") return initialHasAuth ? t("authReplace") : t("authAdd");
                  return initialHasAuth
                    ? t("authKeepCurrent", { user: initial.httpAuthUser ?? "" })
                    : t("authNoCredentials");
                }}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="keep">
                {initialHasAuth
                  ? t("authKeepCurrent", { user: initial.httpAuthUser ?? "" })
                  : t("authNoCredentials")}
              </SelectItem>
              {initialHasAuth ? <SelectItem value="clear">{t("authClear")}</SelectItem> : null}
              <SelectItem value="replace">
                {initialHasAuth ? t("authReplace") : t("authAdd")}
              </SelectItem>
            </SelectContent>
          </Select>
          {authMode === "replace" ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Input
                type="text"
                placeholder={t("authUserPlaceholder")}
                required
                value={authUser}
                onChange={(e) => setAuthUser(e.target.value)}
                disabled={pending}
              />
              <Input
                type="password"
                placeholder={t("authPasswordPlaceholder")}
                required
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
                disabled={pending}
              />
            </div>
          ) : null}
        </div>

        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={pending || !dirty || !collectionSlug}>
            {pending ? t("saving") : t("save")}
          </Button>
        </div>
      </form>
    </Card>
  );
}
