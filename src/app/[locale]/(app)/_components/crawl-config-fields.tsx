"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";

import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  MAX_REFRESH_MINUTES,
  MAX_REQUEST_DELAY_SECONDS,
  MAX_RPM,
  MIN_REFRESH_MINUTES,
} from "@/lib/crawl-config-form";

export type CrawlType = "crawl" | "sitemap" | "open_eplatform" | "feed" | "dcat";
export type CrawlScope = "depth_limited" | "path_prefix";

/**
 * Strip leading whitespace and one or more scheme prefixes, so a pasted
 * "https://…" (or an accidental "https://https://…") collapses to the bare
 * host+path the fixed "https://" addon expects.
 */
export function stripProtocol(raw: string): string {
  return raw.replace(/^\s*(?:https?:\/\/)+/i, "");
}

/**
 * URL entry with a fixed `https://` visual prefix. Stores just the host+path
 * portion in `value`; callers prepend `https://` before submit. `rightSlot`
 * holds an optional adjacent control (e.g. the dialog's Preview button).
 */
export function SourceUrlField({
  id = "url",
  label,
  placeholder,
  value,
  onChange,
  rightSlot,
  disabled,
  required,
  helpText,
}: {
  id?: string;
  label: string;
  placeholder?: string;
  value: string;
  onChange: (stripped: string) => void;
  rightSlot?: ReactNode;
  disabled?: boolean;
  required?: boolean;
  helpText?: ReactNode;
}) {
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <div className={rightSlot ? "grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]" : "grid gap-2"}>
        <InputGroup>
          <InputGroupAddon>
            <span className="text-xs">https://</span>
          </InputGroupAddon>
          <InputGroupInput
            id={id}
            type="text"
            required={required}
            disabled={disabled}
            placeholder={placeholder}
            value={value}
            onChange={(e) => onChange(stripProtocol(e.target.value))}
            onPaste={(e) => {
              const pasted = e.clipboardData.getData("text");
              if (/^https?:\/\//i.test(pasted)) {
                e.preventDefault();
                onChange(stripProtocol(pasted));
              }
            }}
            autoComplete="off"
          />
        </InputGroup>
        {rightSlot}
      </div>
      {helpText ? <p className="text-muted-foreground text-xs">{helpText}</p> : null}
    </div>
  );
}

/**
 * The crawl-method select (follow-links vs sitemap) plus the conditional
 * crawl-scope and depth selects, with the scope help text. Source kind
 * (website / e-services / feed) is chosen upstream; this component only covers
 * the link-following-vs-sitemap method and its scope, so it renders only for
 * website sources.
 */
export function CrawlScopeFields({
  crawlType,
  onCrawlTypeChange,
  crawlScope,
  onCrawlScopeChange,
  depth,
  onDepthChange,
  disabled = false,
  crawlTypeDisabled = false,
  sitemapOptionDisabled = false,
  hint,
  className,
}: {
  crawlType: CrawlType;
  onCrawlTypeChange: (next: CrawlType) => void;
  crawlScope: CrawlScope;
  onCrawlScopeChange: (next: CrawlScope) => void;
  depth: number;
  onDepthChange: (next: number) => void;
  /** Disables the scope + depth selects. */
  disabled?: boolean;
  /** Additionally disables just the crawl-method select (e.g. while probing). */
  crawlTypeDisabled?: boolean;
  /** Disables the "Sitemap-driven" option when no sitemap was detected. */
  sitemapOptionDisabled?: boolean;
  /** Optional notice rendered under the selects, above the scope help. */
  hint?: ReactNode;
  className?: string;
}) {
  const t = useTranslations("CrawlConfig");
  const isEplatform = crawlType === "open_eplatform";
  const showScope = !isEplatform && crawlType === "crawl";
  const showDepth = showScope && crawlScope === "depth_limited";

  return (
    <div className="grid gap-3">
      <div className={className ?? "grid gap-3 md:grid-cols-3"}>
        <div className="grid gap-2">
          <Label htmlFor="crawlType">{t("crawlMethodLabel")}</Label>
          <Select
            value={crawlType}
            onValueChange={(v) => v && onCrawlTypeChange(v as CrawlType)}
            disabled={disabled || crawlTypeDisabled}
          >
            <SelectTrigger id="crawlType">
              <SelectValue>
                {(value: unknown) =>
                  value === "sitemap" ? t("crawlTypeSitemap") : t("crawlTypeFollowLinks")
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="crawl">{t("crawlTypeFollowLinks")}</SelectItem>
              <SelectItem value="sitemap" disabled={sitemapOptionDisabled}>
                {t("crawlTypeSitemap")}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>

        {showScope ? (
          <div className="grid gap-2">
            <Label htmlFor="crawlScope">{t("crawlScopeLabel")}</Label>
            <Select
              value={crawlScope}
              onValueChange={(v) => v && onCrawlScopeChange(v as CrawlScope)}
              disabled={disabled}
            >
              <SelectTrigger id="crawlScope">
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

        {showDepth ? (
          <div className="grid gap-2">
            <Label htmlFor="depth">{t("depthLabel")}</Label>
            <Select
              value={String(depth)}
              onValueChange={(v) => v && onDepthChange(Number(v))}
              disabled={disabled}
            >
              <SelectTrigger id="depth">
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

      {hint}

      {showScope ? (
        <p className="text-muted-foreground max-w-2xl text-[11px]">{t("crawlScopeHelp")}</p>
      ) : null}
    </div>
  );
}

/** The "index linked files (PDF, DOCX …)" checkbox, with optional help text. */
export function IndexLinkedFilesField({
  checked,
  onChange,
  showHelp = false,
  disabled = false,
  label,
  helpText,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  showHelp?: boolean;
  disabled?: boolean;
  /** Override the default "index linked files (PDF, DOCX …)" label. */
  label?: string;
  /** Override the default help text (shown when set, regardless of showHelp). */
  helpText?: string;
}) {
  const t = useTranslations("CrawlConfig");
  const help = helpText ?? (showHelp ? t("indexLinkedFilesHelp") : null);
  return (
    <div className="flex items-start gap-2">
      <Checkbox
        id="indexLinkedFiles"
        checked={checked}
        onCheckedChange={(c) => onChange(c === true)}
        disabled={disabled}
      />
      <div className="grid gap-0.5">
        <Label htmlFor="indexLinkedFiles" className="cursor-pointer text-sm">
          {label ?? t("indexLinkedFilesLabel")}
        </Label>
        {help ? <p className="text-muted-foreground text-[11px]">{help}</p> : null}
      </div>
    </div>
  );
}

/**
 * The "index linked datasets (CSV, XLSX)" opt-in. Separate from
 * `IndexLinkedFilesField` because crawled datasets become SQL-queryable
 * through the collection dataset tools — a deliberate consent gate.
 */
export function IndexLinkedDatasetsField({
  checked,
  onChange,
  disabled = false,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  const t = useTranslations("CrawlConfig");
  return (
    <div className="flex items-start gap-2">
      <Checkbox
        id="indexLinkedDatasets"
        checked={checked}
        onCheckedChange={(c) => onChange(c === true)}
        disabled={disabled}
      />
      <div className="grid gap-0.5">
        <Label htmlFor="indexLinkedDatasets" className="cursor-pointer text-sm">
          {t("indexLinkedDatasetsLabel")}
        </Label>
        <p className="text-muted-foreground text-[11px]">{t("indexLinkedDatasetsHelp")}</p>
      </div>
    </div>
  );
}

/**
 * Advanced indexing settings shared by the add-source dialog and the
 * source-settings form: exclude-URL globs (only meaningful for link-following
 * crawls), refresh interval, rate limit, and request delay. State is owned by
 * the caller as text; parse on submit via `crawl-config-form` helpers.
 */
export function IndexingSettingsFields({
  crawlType,
  excludePatternsText,
  onExcludePatternsChange,
  autoRefresh,
  onAutoRefreshChange,
  refreshIntervalText,
  onRefreshIntervalChange,
  maxRpmText,
  onMaxRpmChange,
  requestDelayText,
  onRequestDelayChange,
  disabled = false,
}: {
  crawlType: CrawlType;
  excludePatternsText: string;
  onExcludePatternsChange: (next: string) => void;
  /** True = re-crawl on a schedule; false = manual (interval hidden). */
  autoRefresh: boolean;
  onAutoRefreshChange: (next: boolean) => void;
  refreshIntervalText: string;
  onRefreshIntervalChange: (next: string) => void;
  maxRpmText: string;
  onMaxRpmChange: (next: string) => void;
  requestDelayText: string;
  onRequestDelayChange: (next: string) => void;
  disabled?: boolean;
}) {
  const t = useTranslations("CrawlConfig");
  const isEplatform = crawlType === "open_eplatform";
  const isFeed = crawlType === "feed";
  const showExclude = crawlType === "crawl";
  const hideRateLimit = isEplatform || isFeed || crawlType === "dcat";

  return (
    <>
      {showExclude ? (
        <div className="grid gap-2">
          <Label htmlFor="excludeUrlPatterns">{t("excludeUrlPatternsLabel")}</Label>
          <Textarea
            id="excludeUrlPatterns"
            value={excludePatternsText}
            onChange={(e) => onExcludePatternsChange(e.target.value)}
            placeholder={t("excludeUrlPatternsPlaceholder")}
            disabled={disabled}
            rows={3}
          />
          <p className="text-muted-foreground max-w-2xl text-[11px]">
            {t("excludeUrlPatternsHelp")}
          </p>
        </div>
      ) : null}

      <div className="grid gap-2">
        <div className="flex items-start gap-2">
          <Checkbox
            id="autoRefresh"
            checked={autoRefresh}
            onCheckedChange={(c) => onAutoRefreshChange(c === true)}
            disabled={disabled}
          />
          <div className="grid gap-0.5">
            <Label htmlFor="autoRefresh" className="cursor-pointer text-sm">
              {t("autoRefreshLabel")}
            </Label>
            <p className="text-muted-foreground text-[11px]">{t("autoRefreshHelp")}</p>
          </div>
        </div>
        {autoRefresh ? (
          <div className="grid gap-2">
            <Label htmlFor="refreshInterval">{t("refreshIntervalLabel")}</Label>
            <Input
              id="refreshInterval"
              type="number"
              min={MIN_REFRESH_MINUTES}
              max={MAX_REFRESH_MINUTES}
              step={1}
              value={refreshIntervalText}
              onChange={(e) => onRefreshIntervalChange(e.target.value)}
              className="sm:w-48"
              disabled={disabled}
            />
            <p className="text-muted-foreground max-w-2xl text-[11px]">
              {t("refreshIntervalHelp")}
            </p>
          </div>
        ) : null}
      </div>

      {!hideRateLimit ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="grid gap-2">
            <Label htmlFor="maxRpm">{t("rateLimitLabel")}</Label>
            <Input
              id="maxRpm"
              type="number"
              min={1}
              max={MAX_RPM}
              step={1}
              value={maxRpmText}
              onChange={(e) => onMaxRpmChange(e.target.value)}
              placeholder={t("rateLimitPlaceholder")}
              disabled={disabled}
            />
            <p className="text-muted-foreground text-[11px]">{t("rateLimitHelp")}</p>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="requestDelay">{t("requestDelayLabel")}</Label>
            <Input
              id="requestDelay"
              type="number"
              min={0}
              max={MAX_REQUEST_DELAY_SECONDS}
              step={1}
              value={requestDelayText}
              onChange={(e) => onRequestDelayChange(e.target.value)}
              placeholder={t("requestDelayPlaceholder")}
              disabled={disabled}
            />
            <p className="text-muted-foreground text-[11px]">{t("requestDelayHelp")}</p>
          </div>
        </div>
      ) : null}
    </>
  );
}
