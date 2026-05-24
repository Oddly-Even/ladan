"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Globe } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Command, CommandGroup, CommandItem, CommandList } from "@/components/ui/command";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import {
  createOrphanSourceAction,
  createSourceAction,
  previewSourceAction,
  triggerRunAction,
} from "@/app/actions/sources";

type PreviewResult = Awaited<ReturnType<typeof previewSourceAction>>;

type SourceSuggestion = {
  id: string;
  url: string;
  crawlType: "crawl" | "sitemap";
  depth: number;
  hasBasicAuth: boolean;
  linkedHere: boolean;
};

export type AvailableCollection = { slug: string; name: string };

const NO_COLLECTION_VALUE = "__none__";

export function NewSourceDialog({
  collectionSlug,
  availableCollections,
}: {
  /** Fixed collection. Omit to render the dialog standalone (e.g. from /sources). */
  collectionSlug?: string;
  /**
   * Required when `collectionSlug` is omitted — the operator picks one
   * inside the dialog. Ignored when `collectionSlug` is provided.
   */
  availableCollections?: AvailableCollection[];
}) {
  const t = useTranslations("Collections.sources.new");
  const tPreview = useTranslations("Collections.sources.new.preview");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [crawlType, setCrawlType] = useState<"crawl" | "sitemap">("crawl");
  const [depth, setDepth] = useState(1);
  const [runNow, setRunNow] = useState(true);
  const [pickedCollectionSlug, setPickedCollectionSlug] = useState<string>("");
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [suggestions, setSuggestions] = useState<SourceSuggestion[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  // Tracks whether the operator picked an existing suggestion — when true the
  // form's crawlType/depth came from the picked source, and the submit will
  // hit the dedup path on the server side.
  const pickedSuggestionUrl = useRef<string | null>(null);

  const isOrphanMode = !collectionSlug && pickedCollectionSlug === NO_COLLECTION_VALUE;
  // The slug we'll create against. Null in orphan mode, and also null
  // until the operator has picked something from the dropdown when
  // running in standalone (/sources) mode.
  const effectiveSlug =
    collectionSlug ??
    (pickedCollectionSlug && !isOrphanMode ? pickedCollectionSlug : null);
  // True iff the operator has decided what to do collection-wise: either a
  // specific collection or explicitly "none".
  const collectionDecided = collectionSlug !== undefined || pickedCollectionSlug !== "";
  // The trigger button is disabled until the operator has at least one
  // collection to choose from in the standalone case (orphan-only is also
  // allowed even with zero collections — that's its main use case).

  function close() {
    setOpen(false);
    setTimeout(() => {
      setUrl("");
      setCrawlType("crawl");
      setDepth(1);
      setRunNow(true);
      setPickedCollectionSlug("");
      setPreview(null);
      setSuggestions([]);
      setShowSuggestions(false);
      pickedSuggestionUrl.current = null;
    }, 200);
  }

  // Debounced autocomplete. We don't fetch until the operator has typed
  // enough that a prefix match is meaningful, and we cancel in-flight
  // requests if the input changes again. Suggestion clears for short input
  // or after a pick are handled in the input/onChange + pickSuggestion
  // paths — keeping the effect strictly external-sync per react-hooks rule.
  useEffect(() => {
    if (!open) return;
    if (url.length < 3) return;
    if (pickedSuggestionUrl.current && pickedSuggestionUrl.current === url) return;
    const controller = new AbortController();
    const handle = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: url });
        if (effectiveSlug) params.set("collectionSlug", effectiveSlug);
        const res = await fetch(`/api/sources/search?${params.toString()}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!res.ok) return;
        const payload = (await res.json()) as { items: SourceSuggestion[] };
        setSuggestions(payload.items);
        setShowSuggestions(payload.items.length > 0);
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        // Swallow — autocomplete failure shouldn't block typing.
      }
    }, 200);
    return () => {
      clearTimeout(handle);
      controller.abort();
    };
  }, [url, open, effectiveSlug]);

  function pickSuggestion(s: SourceSuggestion) {
    setUrl(s.url);
    setCrawlType(s.crawlType);
    setDepth(s.depth);
    setShowSuggestions(false);
    setSuggestions([]);
    pickedSuggestionUrl.current = s.url;
  }

  async function onPreview() {
    setPreviewing(true);
    setPreview(null);
    try {
      const result = await previewSourceAction({ url, crawlType, depth, maxSampleFetches: 30 });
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
      const payload = { url, crawlType, depth };
      let sourceId: string | null = null;
      if (effectiveSlug) {
        const source = await createSourceAction(effectiveSlug, payload);
        sourceId = source.id;
      } else {
        // Orphan path — inert until linked, no run-now.
        const source = await createOrphanSourceAction(payload);
        sourceId = source.id;
      }
      if (effectiveSlug && runNow && sourceId) {
        try {
          await triggerRunAction(effectiveSlug, sourceId);
        } catch (runErr) {
          // The source itself was created — surface a softer toast so the
          // operator knows the source landed but the run didn't queue.
          toast.error(runErr instanceof Error ? runErr.message : t("toastRunFailed"));
        }
      }
      const toastKey = !effectiveSlug
        ? "toastSuccessOrphan"
        : runNow
          ? "toastSuccessWithRun"
          : "toastSuccess";
      toast.success(t(toastKey));
      router.refresh();
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <Button onClick={() => setOpen(true)}>{t("openButton")}</Button>
      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(o) : close())}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>
          <form onSubmit={onSubmit} className="grid gap-4">
            {!collectionSlug ? (
              <div className="grid gap-2">
                <Label htmlFor="collection">{t("collectionLabel")}</Label>
                <Select
                  value={pickedCollectionSlug}
                  onValueChange={(v) => v && setPickedCollectionSlug(v)}
                  required
                >
                  <SelectTrigger id="collection" className="w-full">
                    <SelectValue placeholder={t("collectionPlaceholder")}>
                      {(value: unknown) => {
                        if (value === NO_COLLECTION_VALUE) return t("collectionNoneLabel");
                        const match = availableCollections?.find((c) => c.slug === value);
                        return match ? match.name : t("collectionPlaceholder");
                      }}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {availableCollections?.map((c) => (
                      <SelectItem key={c.slug} value={c.slug}>
                        {c.name}
                      </SelectItem>
                    ))}
                    <SelectItem value={NO_COLLECTION_VALUE}>
                      {t("collectionNoneLabel")}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            <div className="relative grid gap-2">
              <Label htmlFor="url">{t("urlLabel")}</Label>
              <div className="flex gap-2">
                <InputGroup className="flex-1">
                  <InputGroupAddon>
                    <Globe className="size-4" strokeWidth={1.5} />
                  </InputGroupAddon>
                  <InputGroupInput
                    id="url"
                    type="url"
                    required
                    placeholder={t("urlPlaceholder")}
                    value={url}
                    onChange={(e) => {
                      const next = e.target.value;
                      if (pickedSuggestionUrl.current && next !== pickedSuggestionUrl.current) {
                        pickedSuggestionUrl.current = null;
                      }
                      if (next.length < 3) {
                        setSuggestions([]);
                        setShowSuggestions(false);
                      }
                      setUrl(next);
                    }}
                    onFocus={() => suggestions.length > 0 && setShowSuggestions(true)}
                    // Close on blur so clicks land — short timeout lets click handler fire first.
                    onBlur={() => setTimeout(() => setShowSuggestions(false), 150)}
                    autoComplete="off"
                  />
                </InputGroup>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onPreview}
                  disabled={!url || previewing}
                >
                  {previewing ? t("previewing") : t("previewButton")}
                </Button>
              </div>
              {showSuggestions && suggestions.length > 0 ? (
                <Command
                  data-slot="combobox-content"
                  shouldFilter={false}
                  className="bg-popover ring-foreground/10 absolute top-full right-0 left-0 z-10 mt-1 max-h-72 rounded-lg shadow-md ring-1"
                >
                  <CommandList>
                    <CommandGroup heading={t("suggestionsHeading")}>
                      {suggestions.map((s) => (
                        <CommandItem
                          key={s.id}
                          value={s.id}
                          onMouseDown={(e) => {
                            // Prevent input blur from firing before pick handler.
                            e.preventDefault();
                          }}
                          onSelect={() => pickSuggestion(s)}
                          className="flex-col items-start gap-1"
                        >
                          <span className="font-mono text-[12px]">{s.url}</span>
                          <span className="text-muted-foreground inline-flex flex-wrap items-center gap-1 text-[11px]">
                            <Badge variant="outline">{s.crawlType}</Badge>
                            <Badge variant="outline">
                              {t("suggestionDepthBadge", { depth: s.depth })}
                            </Badge>
                            {s.hasBasicAuth ? <Badge variant="outline">basic auth</Badge> : null}
                            {s.linkedHere ? (
                              <Badge variant="secondary">{t("suggestionLinkedHere")}</Badge>
                            ) : null}
                          </span>
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  </CommandList>
                  <p className="text-muted-foreground border-border-subtle border-t px-3 py-1.5 text-[11px]">
                    {t("suggestionsHelp")}
                  </p>
                </Command>
              ) : null}
            </div>

            {preview ? (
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
            ) : null}

            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-2">
                <Label htmlFor="crawlType">{t("crawlTypeLabel")}</Label>
                <Select
                  value={crawlType}
                  onValueChange={(v) => v && setCrawlType(v as "crawl" | "sitemap")}
                >
                  <SelectTrigger id="crawlType">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="crawl">{t("crawlTypeFollowLinks")}</SelectItem>
                    <SelectItem value="sitemap">{t("crawlTypeSitemap")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="depth">{t("depthLabel")}</Label>
                <Input
                  id="depth"
                  type="number"
                  min={0}
                  max={10}
                  value={depth}
                  onChange={(e) => setDepth(Number.parseInt(e.target.value, 10))}
                />
              </div>
            </div>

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

            <DialogFooter>
              <Button type="button" variant="ghost" onClick={close}>
                {tCommon("cancel")}
              </Button>
              <Button type="submit" disabled={submitting || !url || !collectionDecided}>
                {submitting ? t("submitting") : t("submit")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
