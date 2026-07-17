"use client";

/**
 * Document upload for a service's knowledge space — used by both the builder's
 * knowledge step and the service page's knowledge section, so day-one and
 * day-two uploads are the same surface. Classification is confirmed by
 * choosing it (the batch uploads AS the selected level, named on the dropzone
 * itself); a sensitivity the space's embedding model may not process blocks
 * the upload outright.
 */
import { useCallback, useRef, useState } from "react";
import { FileText, Loader2, RefreshCw, TriangleAlert, Upload } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { uploadServiceDocumentAction } from "@/app/actions/services";
import { reingestFileAction } from "@/app/actions/uploaded-files";
import {
  SENSITIVITY_LEVELS,
  sensitivityRank,
  type SensitivityLevel,
} from "@/lib/confidentiality/levels";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatusBadge } from "@/components/ui/status-badge";
import {
  ACCEPTED_EXTENSIONS,
  effectiveMime,
  isAcceptedFile,
} from "../../../collections/[slug]/use-file-upload";

export type ServiceKnowledgeFiles = {
  collectionId: string;
  slug: string;
  name: string;
  modelName: string | null;
  /** The most sensitive data the collection's embedding model may process. */
  modelClearance: SensitivityLevel | null;
  files: {
    id: string;
    name: string;
    status: "queued" | "processing" | "ready" | "failed";
    error: string | null;
    sensitivity: SensitivityLevel;
  }[];
};

export function ServiceUploadPanel({
  service,
  knowledge,
  variant = "card",
}: {
  service: string;
  knowledge: ServiceKnowledgeFiles;
  /** "bare" renders without the Card chrome and title — for hosts that
   *  provide their own frame (the detail page's collapsible upload row). */
  variant?: "card" | "bare";
}) {
  const t = useTranslations("Services.builder.upload");
  const tLevels = useTranslations("Confidentiality.level");
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [sensitivity, setSensitivity] = useState<SensitivityLevel>("internal");
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const blocked =
    knowledge.modelClearance !== null &&
    sensitivityRank(sensitivity) > sensitivityRank(knowledge.modelClearance);

  const upload = useCallback(
    async (picked: File[]) => {
      const accepted = picked.filter((file) => {
        if (isAcceptedFile(file)) return true;
        toast.error(t("unsupportedType", { mime: effectiveMime(file) || "?" }));
        return false;
      });
      if (accepted.length === 0 || blocked) return;
      setUploading(true);
      let failed = 0;
      for (const file of accepted) {
        try {
          const form = new FormData();
          form.append("file", file);
          form.append("collectionId", knowledge.collectionId);
          form.append("sensitivity", sensitivity);
          await uploadServiceDocumentAction(service, form);
        } catch (error) {
          failed += 1;
          toast.error(error instanceof Error ? error.message : String(error));
        }
      }
      setUploading(false);
      if (failed < accepted.length) {
        toast.success(t("queued", { count: accepted.length - failed }));
      }
      router.refresh();
    },
    [blocked, knowledge.collectionId, router, sensitivity, service, t],
  );

  function retry(fileId: string) {
    reingestFileAction(knowledge.slug, fileId)
      .then(() => router.refresh())
      .catch((error: unknown) =>
        toast.error(error instanceof Error ? error.message : String(error)),
      );
  }

  const Wrapper = variant === "bare" ? "div" : Card;
  return (
    <Wrapper className={variant === "bare" ? "grid gap-4" : "grid gap-4 px-5 py-5"}>
      {variant === "bare" ? (
        <p className="text-muted-foreground text-[12.5px] leading-relaxed">{t("lede")}</p>
      ) : (
        <div className="grid gap-1">
          <h2 className="text-[15px] font-semibold">{t("title")}</h2>
          <p className="text-muted-foreground text-[12.5px] leading-relaxed">{t("lede")}</p>
        </div>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="upload-sensitivity">{t("sensitivityLabel")}</Label>
          <Select
            value={sensitivity}
            onValueChange={(v) => setSensitivity((v ?? "internal") as SensitivityLevel)}
          >
            <SelectTrigger id="upload-sensitivity" className="w-56">
              <SelectValue>{(v) => tLevels(String(v))}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {SENSITIVITY_LEVELS.map((level) => (
                <SelectItem key={level} value={level}>
                  {tLevels(level)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <p className="text-muted-foreground max-w-72 text-[11.5px] leading-relaxed">
          {t("sensitivityHint")}
        </p>
      </div>

      {blocked ? (
        <div className="border-destructive/30 bg-destructive/5 text-destructive flex items-start gap-2 rounded-md border px-3 py-2.5 text-[12.5px] leading-relaxed">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {t("clearanceBlocked", {
            model: knowledge.modelName ?? "?",
            level: tLevels(sensitivity),
          })}
        </div>
      ) : null}

      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          void upload(Array.from(e.dataTransfer.files));
        }}
        disabled={uploading || blocked}
        className={`border-border-strong text-muted-foreground grid place-items-center gap-1.5 rounded-lg border border-dashed px-5 py-8 text-[13px] transition-colors disabled:opacity-50 ${
          dragOver ? "border-brand bg-brand-muted/40" : "hover:bg-surface-2/60"
        }`}
      >
        {uploading ? (
          <Loader2 className="size-5 animate-spin" aria-hidden />
        ) : (
          <Upload className="size-5" aria-hidden />
        )}
        <span>{uploading ? t("uploading") : t("dropzone", { level: tLevels(sensitivity) })}</span>
        <span className="text-[11px]">{t("dropzoneFormats")}</span>
      </button>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={ACCEPTED_EXTENSIONS}
        className="hidden"
        onChange={(e) => {
          void upload(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />

      {knowledge.files.length > 0 ? (
        <ul className="divide-border-subtle border-border-subtle grid divide-y rounded-md border">
          {knowledge.files.map((file) => (
            <li key={file.id} className="flex items-center gap-3 px-3.5 py-2.5">
              <FileText className="text-muted-foreground size-4 shrink-0" aria-hidden />
              <div className="grid min-w-0 flex-1 gap-0.5">
                <span className="truncate text-[13px] font-medium">{file.name}</span>
                {file.status === "failed" && file.error ? (
                  <span className="text-destructive truncate text-[11.5px]">{file.error}</span>
                ) : null}
              </div>
              <FileStatusBadge status={file.status} />
              {file.status === "failed" ? (
                <Button size="sm" variant="outline" onClick={() => retry(file.id)}>
                  <RefreshCw className="size-3" aria-hidden />
                  {t("retry")}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </Wrapper>
  );
}

export function FileStatusBadge({
  status,
}: {
  status: ServiceKnowledgeFiles["files"][number]["status"];
}) {
  const t = useTranslations("Services.builder.fileStatus");
  const tone =
    status === "ready"
      ? ("positive" as const)
      : status === "failed"
        ? ("negative" as const)
        : ("neutral" as const);
  return <StatusBadge tone={tone}>{t(status)}</StatusBadge>;
}
