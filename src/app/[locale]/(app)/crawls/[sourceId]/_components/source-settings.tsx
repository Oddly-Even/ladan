"use client";

import { useState, useTransition } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { triggerRunAction, updateSourceAction } from "@/app/actions/sources";

const MIN_CADENCE = 5;
const MAX_CADENCE = 60 * 24 * 30;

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
    crawlType: "crawl" | "sitemap" | "open_eplatform";
    depth: number;
    crawlScope: "depth_limited" | "path_prefix";
    refreshIntervalMinutes: number;
    httpAuthUser: string | null;
    indexLinkedFiles: boolean;
    excludeUrlPatterns: string[];
    maxRequestsPerMinute: number | null;
    requestDelaySeconds: number | null;
  };
};

const MAX_RPM = 600;
const MAX_REQUEST_DELAY_SECONDS = 300;

/** Empty input → null ("use default"); otherwise a bounded integer. */
function parseOptionalRate(value: string, min: number, max: number): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const n = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(n)) return null;
  return Math.min(Math.max(n, min), max);
}

/**
 * The full edit surface for a CrawlSource — replaces the old modal dialog.
 * One card on the Source detail page with url, crawl type, depth, refresh
 * cadence, and HTTP basic-auth. A single Save button submits a diff to
 * `updateSourceAction`, which audits the change and revalidates the
 * collection page.
 */
export function SourceSettings({ sourceId, collectionSlug, initial }: Props) {
  const t = useTranslations("Sources.detail.settings");
  const router = useRouter();
  // Open ePlatform sources can't be reclassified from this surface — the
  // crawl type is locked and `depth` doesn't apply (the eplatform runner
  // walks the catalog API, not a link graph). State still includes the
  // value so the diff/patch logic stays uniform across types.
  const isEplatform = initial.crawlType === "open_eplatform";
  const [crawlType, setCrawlType] = useState<"crawl" | "sitemap" | "open_eplatform">(
    initial.crawlType,
  );
  const [depth, setDepth] = useState(initial.depth);
  const [crawlScope, setCrawlScope] = useState<"depth_limited" | "path_prefix">(initial.crawlScope);
  const [cadence, setCadence] = useState(initial.refreshIntervalMinutes);
  const [indexLinkedFiles, setIndexLinkedFiles] = useState(initial.indexLinkedFiles);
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

  const dirty =
    crawlType !== initial.crawlType ||
    depth !== initial.depth ||
    crawlScope !== initial.crawlScope ||
    cadence !== initial.refreshIntervalMinutes ||
    indexLinkedFiles !== initial.indexLinkedFiles ||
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
    if (cadence < MIN_CADENCE || cadence > MAX_CADENCE) {
      toast.error(t("cadenceOutOfRange", { min: MIN_CADENCE, max: MAX_CADENCE }));
      return;
    }
    const patch: Record<string, unknown> = {};
    if (crawlType !== initial.crawlType) patch.crawlType = crawlType;
    if (depth !== initial.depth) patch.depth = depth;
    if (crawlScope !== initial.crawlScope) patch.crawlScope = crawlScope;
    if (cadence !== initial.refreshIntervalMinutes) patch.refreshIntervalMinutes = cadence;
    if (indexLinkedFiles !== initial.indexLinkedFiles) patch.indexLinkedFiles = indexLinkedFiles;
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

  function onCrawlTypeChange(next: "crawl" | "sitemap") {
    setCrawlType(next);
    if (next === "crawl" && crawlType !== "crawl") setCrawlScope("path_prefix");
  }

  return (
    <Card className="mb-6">
      <form onSubmit={onSubmit} className="grid gap-4 px-4 py-4">
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("title")}</h2>

        <div className="grid gap-1.5">
          <Label htmlFor="src-url">{t("urlLabel")}</Label>
          <Input id="src-url" type="url" value={initial.url} disabled />
        </div>

        {isEplatform ? (
          <div className="text-muted-foreground text-xs">{t("eplatformLocked")}</div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="grid gap-1.5">
              <Label htmlFor="src-crawlType">{t("crawlTypeLabel")}</Label>
              <Select
                value={crawlType}
                onValueChange={(v) => v && onCrawlTypeChange(v as "crawl" | "sitemap")}
                disabled={pending || !collectionSlug}
              >
                <SelectTrigger id="src-crawlType">
                  <SelectValue>
                    {(value: unknown) =>
                      value === "sitemap" ? t("crawlTypeSitemap") : t("crawlTypeFollowLinks")
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="crawl">{t("crawlTypeFollowLinks")}</SelectItem>
                  <SelectItem value="sitemap">{t("crawlTypeSitemap")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {crawlType === "crawl" ? (
              <div className="grid gap-1.5">
                <Label htmlFor="src-crawlScope">{t("crawlScopeLabel")}</Label>
                <Select
                  value={crawlScope}
                  onValueChange={(v) => v && setCrawlScope(v as "depth_limited" | "path_prefix")}
                  disabled={pending || !collectionSlug}
                >
                  <SelectTrigger id="src-crawlScope">
                    <SelectValue>
                      {(value: unknown) =>
                        value === "path_prefix"
                          ? t("crawlScopePathPrefix")
                          : t("crawlScopeDepthLimited")
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent className="w-64 max-w-[calc(100vw-2rem)]">
                    <SelectItem value="depth_limited">{t("crawlScopeDepthLimited")}</SelectItem>
                    <SelectItem value="path_prefix">{t("crawlScopePathPrefix")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            {crawlType === "crawl" && crawlScope === "depth_limited" ? (
              <div className="grid gap-1.5">
                <Label htmlFor="src-depth">{t("depthLabel")}</Label>
                <Select
                  value={String(depth)}
                  onValueChange={(v) => setDepth(Number(v))}
                  disabled={pending || !collectionSlug}
                >
                  <SelectTrigger id="src-depth">
                    <SelectValue>
                      {(value: unknown) =>
                        value === "0" ? t("depth0") : value === "1" ? t("depth1") : t("depth2")
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent className="w-auto min-w-[--anchor-width]">
                    <SelectItem value="0">{t("depth0")}</SelectItem>
                    <SelectItem value="1">{t("depth1")}</SelectItem>
                    <SelectItem value="2">{t("depth2")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            ) : null}
          </div>
        )}

        {!isEplatform && crawlType === "crawl" ? (
          <p className="text-muted-foreground max-w-md text-[11px]">{t("crawlScopeHelp")}</p>
        ) : null}

        {!isEplatform && crawlType === "crawl" ? (
          <div className="grid gap-1.5">
            <Label htmlFor="src-excludeUrlPatterns">{t("excludeUrlPatternsLabel")}</Label>
            <Textarea
              id="src-excludeUrlPatterns"
              value={excludePatternsText}
              onChange={(e) => setExcludePatternsText(e.target.value)}
              placeholder={t("excludeUrlPatternsPlaceholder")}
              disabled={pending || !collectionSlug}
              rows={4}
            />
            <p className="text-muted-foreground max-w-md text-[11px]">
              {t("excludeUrlPatternsHelp")}
            </p>
          </div>
        ) : null}

        <div className="grid gap-1.5">
          <Label htmlFor="src-cadence">{t("cadenceLabel")}</Label>
          <Input
            id="src-cadence"
            type="number"
            min={MIN_CADENCE}
            max={MAX_CADENCE}
            step={1}
            value={cadence}
            onChange={(e) => setCadence(Number.parseInt(e.target.value, 10) || 0)}
            className="w-32"
            disabled={pending || !collectionSlug}
          />
          <p className="text-muted-foreground max-w-md text-[11px]">{t("cadenceHelp")}</p>
        </div>

        {!isEplatform ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="src-maxRpm">{t("rateLimitLabel")}</Label>
              <Input
                id="src-maxRpm"
                type="number"
                min={1}
                max={MAX_RPM}
                step={1}
                value={maxRpmText}
                onChange={(e) => setMaxRpmText(e.target.value)}
                placeholder={t("rateLimitPlaceholder")}
                disabled={pending || !collectionSlug}
              />
              <p className="text-muted-foreground text-[11px]">{t("rateLimitHelp")}</p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="src-requestDelay">{t("requestDelayLabel")}</Label>
              <Input
                id="src-requestDelay"
                type="number"
                min={0}
                max={MAX_REQUEST_DELAY_SECONDS}
                step={1}
                value={requestDelayText}
                onChange={(e) => setRequestDelayText(e.target.value)}
                placeholder={t("requestDelayPlaceholder")}
                disabled={pending || !collectionSlug}
              />
              <p className="text-muted-foreground text-[11px]">{t("requestDelayHelp")}</p>
            </div>
          </div>
        ) : null}

        <div className="flex items-center gap-2">
          <Checkbox
            id="src-indexLinkedFiles"
            checked={indexLinkedFiles}
            onCheckedChange={(checked) => setIndexLinkedFiles(checked === true)}
            disabled={pending || !collectionSlug}
          />
          <div className="grid gap-0.5">
            <Label htmlFor="src-indexLinkedFiles" className="cursor-pointer">
              {t("indexLinkedFilesLabel")}
            </Label>
            <p className="text-muted-foreground text-[11px]">{t("indexLinkedFilesHelp")}</p>
          </div>
        </div>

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

function parsePatternLines(value: string): string[] {
  return Array.from(
    new Set(
      value
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  );
}
