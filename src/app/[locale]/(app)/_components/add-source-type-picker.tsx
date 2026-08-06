"use client";

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ChevronLeft,
  ChevronRight,
  FileText,
  Globe,
  Landmark,
  NotebookPen,
  Sparkles,
  Upload,
  Webhook,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { EmbeddingModelOption } from "@/components/inline-collection-create";
import { Link, usePathname, useRouter } from "@/i18n/navigation";
import { SourceTypeAdvisor } from "./source-type-advisor";
import type { SourceType } from "@/lib/schemas/source-type-advisor";
import { NewSourceDialog, type AvailableCollection } from "../collections/[slug]/new-source-dialog";
import { PushSourceDialog } from "../collections/[slug]/push-source-dialog";
import { CuratedSourceDialog } from "../collections/[slug]/curated-source-dialog";
import {
  effectiveMime,
  isAcceptedFile,
  useFileUpload,
} from "../collections/[slug]/use-file-upload";
import { fileFormatLabel } from "@/lib/sources/source-catalog-types";
import { estimateFileIngestAction } from "@/app/actions/ingest-estimate";
import { FileEstimateSummary, type EstimateState } from "./ingest-estimate";
import type { FileIngestEstimate } from "@/lib/usage/ingest-estimate";

/**
 * Imperative handle: the source-list drag shortcut jumps straight to the file
 * step; hidden-trigger hosts (Morgonbriefen's action row) open the picker from
 * their own button.
 */
export type AddSourceHandle = {
  openFileStep: (files?: File[]) => void;
  openPicker: () => void;
};

export type SourceTypeCardKey = "advisor" | "web" | "file" | "push" | "curated" | "open-data";

type Step = "picker" | "file";

export const AddSourceTypePicker = forwardRef<
  AddSourceHandle,
  {
    collectionSlug?: string;
    embeddingModelName?: string;
    availableCollections?: AvailableCollection[];
    embeddingModels?: EmbeddingModelOption[];
    defaultEmbeddingModelId?: string;
    /** Per-upload byte cap (MAX_UPLOAD_BYTES) — surfaced in the dropzone footnote. */
    maxUploadMb?: number;
    /** Hide the built-in trigger button (when the parent renders its own). */
    hideTrigger?: boolean;
    /**
     * What the built-in trigger opens: the type picker (default), or straight
     * into the file-upload step — the Uppladdningar view's direct action.
     */
    trigger?: "picker" | "file";
    /**
     * "dialog" (default): trigger button + picker dialog. "inline": the type
     * card grid renders directly in page flow. "preview": the same cards are
     * shown non-interactively before a service has a target knowledge space.
     */
    variant?: "dialog" | "inline" | "preview";
    /** Cards to omit — e.g. service surfaces exclude "file" because their
     *  uploads must go through the sensitivity-guarded ServiceUploadPanel. */
    excludeTypes?: ReadonlyArray<SourceTypeCardKey>;
  }
>(function AddSourceTypePicker(
  {
    collectionSlug,
    embeddingModelName,
    availableCollections,
    embeddingModels,
    defaultEmbeddingModelId,
    maxUploadMb = 50,
    hideTrigger,
    trigger = "picker",
    variant = "dialog",
    excludeTypes,
  },
  ref,
) {
  const t = useTranslations("Sources.create");
  const router = useRouter();
  const pathname = usePathname();
  const canAdvise = !excludeTypes?.includes("advisor");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [step, setStep] = useState<Step>("picker");
  const [webOpen, setWebOpen] = useState(false);
  const [pushOpen, setPushOpen] = useState(false);
  const [curatedOpen, setCuratedOpen] = useState(false);
  const [advisorOpen, setAdvisorOpen] = useState(false);
  const [queued, setQueued] = useState<File[]>([]);

  useImperativeHandle(ref, () => ({
    openFileStep,
    openPicker() {
      openPicker();
    },
  }));

  function openFileStep(files?: File[]) {
    setStep("file");
    setQueued(files ? files.filter(isAcceptedFile) : []);
    setPickerOpen(true);
  }

  function openPicker() {
    setStep("picker");
    setQueued([]);
    setPickerOpen(true);
  }

  function chooseWeb() {
    setPickerOpen(false);
    setWebOpen(true);
  }
  function choosePush() {
    setPickerOpen(false);
    setPushOpen(true);
  }
  function chooseCurated() {
    setPickerOpen(false);
    setCuratedOpen(true);
  }
  function openAdvisor() {
    setPickerOpen(false);
    setAdvisorOpen(true);
  }
  // Open-data installs happen on the dedicated /open-data surface — carry the
  // target space and the way back so the operator returns where they left off.
  const openDataHref = collectionSlug
    ? `/open-data?collection=${encodeURIComponent(collectionSlug)}&next=${encodeURIComponent(pathname)}`
    : "/open-data";

  // Route an advisor recommendation into the matching create flow. The advisor
  // ranks the four source types; it never creates the source itself.
  function routeFromAdvisor(sourceType: SourceType) {
    if (sourceType === "web") chooseWeb();
    else if (sourceType === "push") choosePush();
    else if (sourceType === "curated") chooseCurated();
    else router.push(openDataHref);
  }

  return (
    <>
      {variant === "inline" || variant === "preview" ? (
        <TypeCardGrid
          className="sm:grid-cols-2"
          exclude={excludeTypes}
          onAdvisor={openAdvisor}
          onWeb={() => setWebOpen(true)}
          onFile={() => openFileStep()}
          onPush={() => setPushOpen(true)}
          onCurated={() => setCuratedOpen(true)}
          openDataHref={openDataHref}
          disabled={variant === "preview"}
        />
      ) : hideTrigger ? null : trigger === "file" ? (
        <Button onClick={() => openFileStep()}>{t("uploadButton")}</Button>
      ) : (
        <Button onClick={openPicker}>{t("openButton")}</Button>
      )}

      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent className="sm:max-w-lg">
          {step === "picker" ? (
            <>
              <DialogHeader>
                <DialogTitle>{t("title")}</DialogTitle>
                <DialogDescription>{t("description")}</DialogDescription>
              </DialogHeader>
              <TypeCardGrid
                exclude={excludeTypes}
                onAdvisor={openAdvisor}
                onWeb={chooseWeb}
                onFile={() => setStep("file")}
                onPush={choosePush}
                onCurated={chooseCurated}
                openDataHref={openDataHref}
                onOpenDataNavigate={() => setPickerOpen(false)}
              />
            </>
          ) : (
            <FileUploadStep
              fixedCollectionSlug={collectionSlug}
              collections={availableCollections ?? []}
              queued={queued}
              setQueued={setQueued}
              maxUploadMb={maxUploadMb}
              onBack={() => setStep("picker")}
              onDone={() => setPickerOpen(false)}
            />
          )}
        </DialogContent>
      </Dialog>

      <NewSourceDialog
        collectionSlug={collectionSlug}
        embeddingModelName={embeddingModelName}
        availableCollections={availableCollections}
        embeddingModels={embeddingModels}
        defaultEmbeddingModelId={defaultEmbeddingModelId}
        open={webOpen}
        onOpenChange={setWebOpen}
        hideTrigger
      />
      <PushSourceDialog
        collectionSlug={collectionSlug}
        availableCollections={availableCollections}
        embeddingModels={embeddingModels}
        defaultEmbeddingModelId={defaultEmbeddingModelId}
        open={pushOpen}
        onOpenChange={setPushOpen}
      />
      <CuratedSourceDialog
        collectionSlug={collectionSlug}
        availableCollections={availableCollections}
        embeddingModels={embeddingModels}
        defaultEmbeddingModelId={defaultEmbeddingModelId}
        open={curatedOpen}
        onOpenChange={setCuratedOpen}
      />
      {canAdvise ? (
        <SourceTypeAdvisor
          open={advisorOpen}
          onOpenChange={setAdvisorOpen}
          onPick={routeFromAdvisor}
          excludeTypes={excludeTypes?.filter(
            (key): key is SourceType =>
              key === "web" || key === "push" || key === "curated" || key === "open-data",
          )}
        />
      ) : null}
    </>
  );
});

/**
 * The source-type card menu, shared between the picker dialog and the inline
 * variant so the two surfaces can never present different palettes.
 */
function TypeCardGrid({
  exclude,
  onAdvisor,
  onWeb,
  onFile,
  onPush,
  onCurated,
  openDataHref,
  onOpenDataNavigate,
  className,
  disabled = false,
}: {
  exclude?: ReadonlyArray<SourceTypeCardKey>;
  onAdvisor: () => void;
  onWeb: () => void;
  onFile: () => void;
  onPush: () => void;
  onCurated: () => void;
  openDataHref: string;
  onOpenDataNavigate?: () => void;
  className?: string;
  disabled?: boolean;
}) {
  const t = useTranslations("Sources.create");
  const show = (key: SourceTypeCardKey) => !exclude?.includes(key);
  return (
    <div className={cn("grid gap-2", className)}>
      {show("advisor") ? (
        <TypeCard
          icon={<Sparkles strokeWidth={1.75} />}
          title={t("advisorButton")}
          description={t("advisorButtonDescription")}
          onClick={onAdvisor}
          accent
          disabled={disabled}
        />
      ) : null}
      {show("web") ? (
        <TypeCard
          icon={<Globe strokeWidth={1.75} />}
          title={t("webTitle")}
          description={t("webDescription")}
          onClick={onWeb}
          disabled={disabled}
        />
      ) : null}
      {show("file") ? (
        <TypeCard
          icon={<FileText strokeWidth={1.75} />}
          title={t("fileTitle")}
          description={t("fileDescription")}
          onClick={onFile}
          disabled={disabled}
        />
      ) : null}
      {show("push") ? (
        <TypeCard
          icon={<Webhook strokeWidth={1.75} />}
          title={t("pushTitle")}
          description={t("pushDescription")}
          onClick={onPush}
          disabled={disabled}
        />
      ) : null}
      {show("curated") ? (
        <TypeCard
          icon={<NotebookPen strokeWidth={1.75} />}
          title={t("curatedTitle")}
          description={t("curatedDescription")}
          onClick={onCurated}
          disabled={disabled}
        />
      ) : null}
      {/* Open-data sources are installed from the dedicated /open-data
          surface — dashed card links out rather than opening a step. */}
      {show("open-data") ? (
        <TypeCard
          icon={<Landmark strokeWidth={1.75} />}
          title={t("openDataTitle")}
          description={t("openDataDescription")}
          href={openDataHref}
          onNavigate={onOpenDataNavigate}
          dashed
          disabled={disabled}
        />
      ) : null}
    </div>
  );
}

function TypeCard({
  icon,
  title,
  description,
  onClick,
  href,
  onNavigate,
  dashed,
  accent,
  disabled,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  onClick?: () => void;
  href?: string;
  onNavigate?: () => void;
  dashed?: boolean;
  /** Brand-tinted treatment for the AI advisor entry, so it reads as the lead. */
  accent?: boolean;
  disabled?: boolean;
}) {
  const body = (
    <>
      <span
        className={cn(
          "grid size-10 shrink-0 place-items-center rounded-lg [&>svg]:size-[18px]",
          accent ? "bg-brand-muted text-brand-strong" : "bg-surface-2 text-brand",
        )}
      >
        {icon}
      </span>
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="text-[15px] font-semibold">{title}</span>
        <span className="text-muted-foreground text-[13px] font-normal">{description}</span>
      </span>
      {disabled ? null : (
        <ChevronRight className="text-muted-foreground size-4 shrink-0" aria-hidden />
      )}
    </>
  );
  const className = cn(
    "group flex items-center gap-3.5 rounded-xl border px-3.5 py-3 text-left transition-colors",
    disabled
      ? "border-border-subtle bg-surface-2/35 cursor-default"
      : dashed
        ? "border-border border-dashed hover:border-solid hover:border-brand-ring hover:bg-surface-2"
        : accent
          ? "border-brand-ring bg-brand-muted/40 hover:bg-brand-muted/70"
          : "border-border hover:border-brand-ring hover:bg-brand-muted/40",
  );
  if (disabled) {
    return (
      <div className={className} aria-disabled="true">
        {body}
      </div>
    );
  }
  if (href) {
    return (
      <Link href={href} onClick={onNavigate} className={className}>
        {body}
      </Link>
    );
  }
  return (
    <button type="button" onClick={onClick} className={className}>
      {body}
    </button>
  );
}

function FileUploadStep({
  fixedCollectionSlug,
  collections,
  queued,
  setQueued,
  maxUploadMb,
  onBack,
  onDone,
}: {
  /** Host page's collection — set on collection pages, absent on /sources and Morgonbriefen. */
  fixedCollectionSlug: string | undefined;
  collections: AvailableCollection[];
  queued: File[];
  setQueued: (next: File[]) => void;
  maxUploadMb: number;
  onBack: () => void;
  onDone: () => void;
}) {
  const t = useTranslations("Sources.create");
  const tUpload = useTranslations("Collections.files.upload");
  const tBytes = useTranslations("Collections.files.bytes");
  const router = useRouter();
  // Files upload INTO a kunskapsyta — hosts without a fixed one (the /sources
  // and Morgonbriefen pickers) choose the target here.
  const [targetSlug, setTargetSlug] = useState(fixedCollectionSlug ?? collections[0]?.slug ?? "");
  const { uploadFiles, accept } = useFileUpload(targetSlug);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [estimate, setEstimate] = useState<EstimateState<FileIngestEstimate>>({ kind: "idle" });

  // Pre-ingest cost estimate over the queued batch — recomputed (debounced)
  // as files are added/removed or the target kunskapsyta changes. The sizes
  // and mimes are known client-side; the server prices them against the
  // collection's embedding models and the deployment's ingest history.
  // All state writes are deferred into the debounce callback so the effect
  // body stays render-safe; an empty queue needs no reset because the parent
  // only renders the summary while files are queued.
  useEffect(() => {
    if (queued.length === 0) return;
    let cancelled = false;
    const handle = setTimeout(() => {
      if (cancelled) return;
      setEstimate({ kind: "loading" });
      estimateFileIngestAction({
        collectionSlug: targetSlug || null,
        files: queued.map((f) => ({ mime: effectiveMime(f), sizeBytes: f.size })),
      })
        .then((value) => {
          if (!cancelled) setEstimate({ kind: "ready", value });
        })
        .catch(() => {
          if (!cancelled) setEstimate({ kind: "error" });
        });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [queued, targetSlug]);

  function formatBytes(bytes: number): string {
    if (bytes < 1024) return tBytes("b", { n: bytes });
    if (bytes < 1024 * 1024) return tBytes("kb", { n: (bytes / 1024).toFixed(1) });
    return tBytes("mb", { n: (bytes / (1024 * 1024)).toFixed(1) });
  }

  function addFiles(picked: File[]) {
    const accepted = picked.filter((file) => {
      if (isAcceptedFile(file)) return true;
      tUpload("unsupportedType", { mime: file.type || tUpload("unsupportedTypeUnknown") });
      return false;
    });
    if (accepted.length > 0) setQueued([...queued, ...accepted]);
  }

  async function onSubmit() {
    if (queued.length === 0 || !targetSlug) return;
    setBusy(true);
    try {
      await uploadFiles(queued);
      onDone();
      setQueued([]);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("fileStepTitle")}</DialogTitle>
        <DialogDescription>{t("fileStepDescription")}</DialogDescription>
      </DialogHeader>

      <button
        type="button"
        onClick={onBack}
        className="text-muted-foreground hover:text-foreground -mt-1 inline-flex w-fit items-center gap-1.5 font-mono text-[12px] transition-colors"
      >
        <ChevronLeft className="size-3.5" aria-hidden />
        {t("fileStepBack")}
      </button>

      {!fixedCollectionSlug ? (
        collections.length > 0 ? (
          <div className="grid gap-2">
            <Label htmlFor="uploadTargetSpace">{t("fileSpaceLabel")}</Label>
            <Select value={targetSlug} onValueChange={(v) => v && setTargetSlug(v as string)}>
              <SelectTrigger id="uploadTargetSpace" className="w-full">
                {/* Base UI Select.Value renders the raw value — map slug → name. */}
                <SelectValue>
                  {(v: unknown) => collections.find((c) => c.slug === v)?.name ?? String(v)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {collections.map((c) => (
                  <SelectItem key={c.slug} value={c.slug}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : (
          <p className="text-muted-foreground text-[13px]">{t("fileNoSpaces")}</p>
        )
      ) : null}

      <input
        ref={inputRef}
        type="file"
        multiple
        accept={accept}
        className="sr-only"
        onChange={(e) => {
          addFiles(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />

      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        onDragEnter={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          setDragActive(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          addFiles(Array.from(e.dataTransfer.files ?? []));
        }}
        className={cn(
          "grid place-items-center gap-3 rounded-xl border border-dashed px-6 py-8 text-center transition-colors",
          dragActive
            ? "border-brand bg-brand-muted/40"
            : "border-border-strong hover:bg-surface-2/60",
        )}
      >
        <span className="bg-card text-brand grid size-12 place-items-center rounded-full border">
          <Upload className="size-5" aria-hidden />
        </span>
        <span className="text-[15px] font-semibold">
          {t.rich("fileDropTitle", {
            browse: (chunks) => <span className="text-brand">{chunks}</span>,
          })}
        </span>
        <span className="text-muted-foreground text-[13px]">{t("fileDropHint")}</span>
        <span className="text-faint font-mono text-[11px] tracking-wide uppercase">
          {t("fileFormats", { max: maxUploadMb })}
        </span>
      </button>

      {queued.length > 0 ? (
        <ul className="grid gap-2">
          {queued.map((file, i) => (
            <li
              key={`${file.name}-${i}`}
              className="border-border flex items-center gap-3 rounded-lg border px-3 py-2.5"
            >
              <span className="bg-surface-2 text-muted-foreground grid size-9 shrink-0 place-items-center rounded-lg">
                <FileText className="size-4" aria-hidden />
              </span>
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="truncate text-sm font-medium">{file.name}</span>
                <span className="text-muted-foreground font-mono text-[11px]">
                  {fileFormatLabel(effectiveMime(file))} · {formatBytes(file.size)}
                </span>
              </span>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={tUpload("removeQueued")}
                onClick={() => setQueued(queued.filter((_, idx) => idx !== i))}
              >
                <X />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}

      {queued.length > 0 ? <FileEstimateSummary state={estimate} /> : null}

      <div className="flex items-center justify-end gap-2 pt-1">
        <Button variant="ghost" onClick={onBack} disabled={busy}>
          {tUpload("cancel")}
        </Button>
        <Button onClick={onSubmit} disabled={busy || queued.length === 0 || !targetSlug}>
          {queued.length > 0 ? t("fileSubmit", { count: queued.length }) : t("fileSubmitEmpty")}
        </Button>
      </div>
    </>
  );
}
