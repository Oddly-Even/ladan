"use client";

import { useState } from "react";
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
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { createSourceAction, previewSourceAction } from "@/app/actions/sources";

type PreviewResult = Awaited<ReturnType<typeof previewSourceAction>>;

export function NewSourceDialog({ collectionSlug }: { collectionSlug: string }) {
  const t = useTranslations("Collections.sources.new");
  const tPreview = useTranslations("Collections.sources.new.preview");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [crawlType, setCrawlType] = useState<"crawl" | "sitemap">("crawl");
  const [depth, setDepth] = useState(1);
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [submitting, setSubmitting] = useState(false);

  function close() {
    setOpen(false);
    setTimeout(() => {
      setUrl("");
      setCrawlType("crawl");
      setDepth(1);
      setPreview(null);
    }, 200);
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
    setSubmitting(true);
    try {
      await createSourceAction(collectionSlug, {
        url,
        crawlType,
        depth,
      });
      toast.success(t("toastSuccess"));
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
            <div className="grid gap-2">
              <Label htmlFor="url">{t("urlLabel")}</Label>
              <div className="flex gap-2">
                <Input
                  id="url"
                  type="url"
                  required
                  placeholder={t("urlPlaceholder")}
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={onPreview}
                  disabled={!url || previewing}
                >
                  {previewing ? t("previewing") : t("previewButton")}
                </Button>
              </div>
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

            <DialogFooter>
              <Button type="button" variant="ghost" onClick={close}>
                {tCommon("cancel")}
              </Button>
              <Button type="submit" disabled={submitting || !url}>
                {submitting ? t("submitting") : t("submit")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
