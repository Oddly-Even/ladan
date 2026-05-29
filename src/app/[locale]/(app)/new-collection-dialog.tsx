"use client";

import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ArrowLeft, ArrowRight } from "lucide-react";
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
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { createCollectionAction } from "@/app/actions/collections";
import { createSourceAction } from "@/app/actions/sources";

type EmbeddingModelOption = {
  id: string;
  name: string;
  providerLabel: string;
};

function groupByProvider(models: EmbeddingModelOption[]): [string, EmbeddingModelOption[]][] {
  const map = new Map<string, EmbeddingModelOption[]>();
  for (const m of models) {
    const list = map.get(m.providerLabel) ?? [];
    list.push(m);
    map.set(m.providerLabel, list);
  }
  return Array.from(map.entries());
}

export function NewCollectionDialog({
  availableModels,
  defaultEmbeddingModelId,
}: {
  availableModels: EmbeddingModelOption[];
  /**
   * Pre-selects this model in the dropdown. Pass the id of the row flagged
   * `is_default = true` so operators don't have to pick every time. The
   * server-side fallback would still kick in if this is absent, but
   * pre-filling the UI keeps the chosen model visible before submit.
   */
  defaultEmbeddingModelId?: string;
}) {
  const router = useRouter();
  const t = useTranslations("Collections.newDialog");
  const tSource = useTranslations("Collections.sources.new");
  const tCommon = useTranslations("Common");
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [modelId, setModelId] = useState(defaultEmbeddingModelId ?? "");
  const [addSource, setAddSource] = useState(true);
  const [sourceUrl, setSourceUrl] = useState("");
  const [crawlType, setCrawlType] = useState<"crawl" | "sitemap">("crawl");
  const [crawlScope, setCrawlScope] = useState<"depth_limited" | "path_prefix">("path_prefix");
  const [depth, setDepth] = useState(1);
  const [indexLinkedFiles, setIndexLinkedFiles] = useState(false);
  const [exposeMcp, setExposeMcp] = useState(true);
  const [mcpSlug, setMcpSlug] = useState("");
  const [mcpName, setMcpName] = useState("");
  const [submitting, setSubmitting] = useState(false);

  function close() {
    setOpen(false);
    setTimeout(() => {
      setStep(1);
      setSlug("");
      setName("");
      setModelId(defaultEmbeddingModelId ?? "");
      setAddSource(true);
      setSourceUrl("");
      setCrawlType("crawl");
      setCrawlScope("path_prefix");
      setDepth(1);
      setIndexLinkedFiles(false);
      setExposeMcp(true);
      setMcpSlug("");
      setMcpName("");
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const result = await createCollectionAction({
        slug,
        name,
        embeddingModelId: modelId,
        mcpExposure: exposeMcp
          ? {
              enabled: true,
              slug: mcpSlug || slug,
              name: mcpName || t("defaultMcpName", { name }),
              auth: { mode: "api_key" },
            }
          : { enabled: false },
      });
      if (addSource && sourceUrl.trim()) {
        await createSourceAction(result.collection.slug, {
          url: sourceUrl.trim(),
          crawlType,
          crawlScope,
          depth,
          indexLinkedFiles,
        });
      }
      toast.success(result.mcpServer ? t("toastSuccessWithMcp") : t("toastSuccessWithoutMcp"));
      router.push(`/collections/${result.collection.slug}`);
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
      <Button onClick={() => setOpen(true)} disabled={availableModels.length === 0}>
        {t("openButton")}
      </Button>
      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(o) : close())}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t(`steps.${step}.title`)}</DialogTitle>
            <DialogDescription>
              {t.rich(`steps.${step}.description`, { strong: (c) => <strong>{c}</strong> })}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={onSubmit} className="grid gap-4">
            <div className="text-muted-foreground font-mono text-[10px] tracking-wide uppercase">
              {t("stepIndicator", { current: step, total: 3 })}
            </div>

            {step === 1 ? (
              <>
                <div className="grid gap-2">
                  <Label htmlFor="name">{t("nameLabel")}</Label>
                  <Input
                    id="name"
                    required
                    placeholder={t("namePlaceholder")}
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      if (!mcpName) setMcpName(t("defaultMcpName", { name: e.target.value }));
                    }}
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="slug">{t("slugLabel")}</Label>
                  <Input
                    id="slug"
                    required
                    pattern="^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$"
                    placeholder={t("slugPlaceholder")}
                    value={slug}
                    onChange={(e) => {
                      setSlug(e.target.value);
                      if (!mcpSlug) setMcpSlug(e.target.value);
                    }}
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="model">{t("modelLabel")}</Label>
                  <Select value={modelId} onValueChange={(v) => v && setModelId(v)} required>
                    <SelectTrigger id="model" className="w-full min-w-0 overflow-hidden">
                      <SelectValue placeholder={t("modelPlaceholder")}>
                        {(value: unknown) => {
                          const selected = availableModels.find((m) => m.id === value);
                          return selected?.name ?? t("modelPlaceholder");
                        }}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {groupByProvider(availableModels).map(([provider, models]) => (
                        <SelectGroup key={provider}>
                          <SelectLabel>{provider}</SelectLabel>
                          {models.map((m) => (
                            <SelectItem key={m.id} value={m.id}>
                              {m.name}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </>
            ) : null}

            {step === 2 ? (
              <>
                <label className="flex items-center gap-2">
                  <Checkbox
                    checked={addSource}
                    onCheckedChange={(checked) => setAddSource(checked === true)}
                  />
                  <span className="text-sm font-medium">{t("addSourceLabel")}</span>
                </label>
                {addSource ? (
                  <>
                    <div className="grid gap-2">
                      <Label htmlFor="src-url">{tSource("urlLabel")}</Label>
                      <Input
                        id="src-url"
                        type="url"
                        placeholder={tSource("urlPlaceholder")}
                        value={sourceUrl}
                        onChange={(e) => setSourceUrl(e.target.value)}
                      />
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="grid gap-2">
                        <Label htmlFor="src-crawl-type">{tSource("crawlTypeLabel")}</Label>
                        <Select
                          value={crawlType}
                          onValueChange={(value) =>
                            value && setCrawlType(value as typeof crawlType)
                          }
                        >
                          <SelectTrigger id="src-crawl-type">
                            <SelectValue>
                              {(value: unknown) =>
                                value === "sitemap"
                                  ? tSource("crawlTypeSitemap")
                                  : tSource("crawlTypeFollowLinks")
                              }
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="crawl">{tSource("crawlTypeFollowLinks")}</SelectItem>
                            <SelectItem value="sitemap">{tSource("crawlTypeSitemap")}</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      {crawlType === "crawl" ? (
                        <div className="grid gap-2">
                          <Label htmlFor="src-crawl-scope">{tSource("crawlScopeLabel")}</Label>
                          <Select
                            value={crawlScope}
                            onValueChange={(value) =>
                              value && setCrawlScope(value as typeof crawlScope)
                            }
                          >
                            <SelectTrigger id="src-crawl-scope">
                              <SelectValue>
                                {(value: unknown) =>
                                  value === "path_prefix"
                                    ? tSource("crawlScopePathPrefix")
                                    : tSource("crawlScopeDepthLimited")
                                }
                              </SelectValue>
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="path_prefix">
                                {tSource("crawlScopePathPrefix")}
                              </SelectItem>
                              <SelectItem value="depth_limited">
                                {tSource("crawlScopeDepthLimited")}
                              </SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                      ) : null}
                    </div>
                    {crawlType === "crawl" && crawlScope === "depth_limited" ? (
                      <div className="grid gap-2">
                        <Label htmlFor="src-depth">{tSource("depthLabel")}</Label>
                        <Select
                          value={String(depth)}
                          onValueChange={(value) => setDepth(Number(value))}
                        >
                          <SelectTrigger id="src-depth">
                            <SelectValue>
                              {(value: unknown) =>
                                value === "0"
                                  ? tSource("depth0")
                                  : value === "1"
                                    ? tSource("depth1")
                                    : tSource("depth2")
                              }
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="0">{tSource("depth0")}</SelectItem>
                            <SelectItem value="1">{tSource("depth1")}</SelectItem>
                            <SelectItem value="2">{tSource("depth2")}</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    ) : null}
                    <label className="flex items-center gap-2">
                      <Checkbox
                        checked={indexLinkedFiles}
                        onCheckedChange={(checked) => setIndexLinkedFiles(checked === true)}
                      />
                      <span className="text-sm font-medium">
                        {tSource("indexLinkedFilesLabel")}
                      </span>
                    </label>
                  </>
                ) : null}
              </>
            ) : null}

            {step === 3 ? (
              <>
                <label className="flex items-center gap-2">
                  <Checkbox
                    checked={exposeMcp}
                    onCheckedChange={(checked) => setExposeMcp(checked === true)}
                  />
                  <span className="text-sm font-medium">{t("exposeMcpLabel")}</span>
                </label>
                {exposeMcp ? (
                  <>
                    <div className="grid gap-2">
                      <Label htmlFor="mcp-slug">{t("mcpSlugLabel")}</Label>
                      <Input
                        id="mcp-slug"
                        required
                        pattern="^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$"
                        value={mcpSlug || slug}
                        onChange={(e) => setMcpSlug(e.target.value)}
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor="mcp-name">{t("mcpNameLabel")}</Label>
                      <Input
                        id="mcp-name"
                        required
                        value={mcpName || t("defaultMcpName", { name })}
                        onChange={(e) => setMcpName(e.target.value)}
                      />
                    </div>
                  </>
                ) : null}
              </>
            ) : null}

            <DialogFooter>
              {step === 1 ? (
                <Button type="button" variant="ghost" onClick={close}>
                  {tCommon("cancel")}
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setStep((s) => (s - 1) as 1 | 2)}
                >
                  <ArrowLeft className="size-3" />
                  {t("back")}
                </Button>
              )}
              {step < 3 ? (
                <Button
                  type="button"
                  onClick={() => setStep((s) => (s + 1) as 2 | 3)}
                  disabled={step === 1 && (!slug || !name || !modelId)}
                >
                  {t("next")}
                  <ArrowRight className="size-3" />
                </Button>
              ) : (
                <Button type="submit" disabled={submitting || !slug || !name || !modelId}>
                  {submitting ? t("creating") : t("create")}
                </Button>
              )}
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
