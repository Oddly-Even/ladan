"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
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
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [crawlType, setCrawlType] = useState<"crawl" | "sitemap">("crawl");
  const [depth, setDepth] = useState(1);
  const [updateIntervalMinutes, setUpdateIntervalMinutes] = useState<number | null>(1440);
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [submitting, setSubmitting] = useState(false);

  function close() {
    setOpen(false);
    setTimeout(() => {
      setUrl("");
      setCrawlType("crawl");
      setDepth(1);
      setUpdateIntervalMinutes(1440);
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
      toast.error(err instanceof Error ? err.message : "Preview failed");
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
        updateIntervalMinutes,
      });
      toast.success("Source added");
      router.refresh();
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to add source");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <Button onClick={() => setOpen(true)}>+ Add source</Button>
      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(o) : close())}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Add crawl source</DialogTitle>
            <DialogDescription>
              Link-following is scoped to the seed URL&apos;s path prefix. To crawl a whole site,
              seed with the root.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={onSubmit} className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="url">Seed URL</Label>
              <div className="flex gap-2">
                <Input
                  id="url"
                  type="url"
                  required
                  placeholder="https://sundsvall.se/upplev"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={onPreview}
                  disabled={!url || previewing}
                >
                  {previewing ? "Probing…" : "Preview"}
                </Button>
              </div>
            </div>

            {preview ? (
              <Alert>
                <AlertDescription className="grid gap-1 text-xs">
                  <div>
                    <span className="text-muted-foreground">Seed</span>{" "}
                    {preview.seed.reachable ? (
                      <Badge variant="secondary">HTTP {preview.seed.httpStatus}</Badge>
                    ) : (
                      <Badge variant="destructive">unreachable</Badge>
                    )}
                  </div>
                  <div>
                    <span className="text-muted-foreground">robots.txt</span>{" "}
                    {preview.robotsTxt.found ? (
                      preview.robotsTxt.allowsSeed ? (
                        <Badge variant="secondary">allows seed</Badge>
                      ) : (
                        <Badge variant="destructive">disallows seed</Badge>
                      )
                    ) : (
                      <Badge variant="outline">not found</Badge>
                    )}
                  </div>
                  <div>
                    <span className="text-muted-foreground">Sitemap</span>{" "}
                    {preview.sitemap.found
                      ? `${preview.sitemap.urlCount} URL(s) in scope (of ${preview.sitemap.totalUrlsInSitemap} total)`
                      : "not found"}
                  </div>
                  <div>
                    <span className="text-muted-foreground">Sample crawl</span>{" "}
                    {preview.sampleCrawl.urlsDiscovered} URL(s) discovered in{" "}
                    {preview.sampleCrawl.pagesFetched} fetch(es)
                    {preview.sampleCrawl.hitCap ? " (cap hit — actual count likely higher)" : ""}
                  </div>
                  {preview.warnings.length > 0 ? (
                    <div className="mt-2">
                      <span className="text-muted-foreground">Warnings</span>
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
                <Label htmlFor="crawlType">Crawl type</Label>
                <Select
                  value={crawlType}
                  onValueChange={(v) => v && setCrawlType(v as "crawl" | "sitemap")}
                >
                  <SelectTrigger id="crawlType">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="crawl">Follow links (depth-limited)</SelectItem>
                    <SelectItem value="sitemap">Sitemap-driven</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="depth">Link depth</Label>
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

            <div className="grid gap-2">
              <Label htmlFor="interval">Auto-recrawl interval</Label>
              <Select
                value={updateIntervalMinutes === null ? "manual" : String(updateIntervalMinutes)}
                onValueChange={(v) => {
                  if (v === null) return;
                  setUpdateIntervalMinutes(v === "manual" ? null : Number.parseInt(v, 10));
                }}
              >
                <SelectTrigger id="interval">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="manual">Manual only</SelectItem>
                  <SelectItem value="60">Every hour</SelectItem>
                  <SelectItem value="360">Every 6 hours</SelectItem>
                  <SelectItem value="1440">Daily</SelectItem>
                  <SelectItem value="10080">Weekly</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <DialogFooter>
              <Button type="button" variant="ghost" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" disabled={submitting || !url}>
                {submitting ? "Adding…" : "Add source"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
