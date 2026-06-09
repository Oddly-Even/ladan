"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { AlertTriangle, Upload } from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { RadioGroup, RadioGroupCard } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { importCrawlSourcesAction } from "@/app/actions/imports";
import {
  parseImportCsv,
  parseUrlLines,
  toPayload,
  type ParsedImportRow,
} from "./_components/parse-import-csv";

type AvailableCollection = { slug: string; name: string };

const PREVIEW_LIMIT = 100;
/** Sentinel for "no knowledge space" — sources are staged unlinked (orphan). */
const NO_COLLECTION = "__none__";

export function ImportSourcesDialog({
  availableCollections,
  openButtonLabel,
}: {
  availableCollections: AvailableCollection[];
  openButtonLabel?: string;
}) {
  const t = useTranslations("ImportSources");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [open, setOpen] = useState(false);
  const [collectionValue, setCollectionValue] = useState(NO_COLLECTION);
  const [tab, setTab] = useState<"csv" | "paste">("csv");
  const [rows, setRows] = useState<ParsedImportRow[]>([]);
  const [fileName, setFileName] = useState<string | null>(null);
  const [pasteText, setPasteText] = useState("");
  const [startMode, setStartMode] = useState<"now" | "later">("later");
  const [submitting, setSubmitting] = useState(false);

  const hasCollection = collectionValue !== NO_COLLECTION;
  const validRows = useMemo(() => rows.filter((r) => r.valid), [rows]);
  const invalidCount = rows.length - validRows.length;
  const canSubmit = validRows.length > 0 && !submitting;

  function reset() {
    setCollectionValue(NO_COLLECTION);
    setTab("csv");
    setRows([]);
    setFileName(null);
    setPasteText("");
    setStartMode("later");
    setSubmitting(false);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function close() {
    setOpen(false);
    // Defer the reset so the dialog's close animation doesn't flash empty state.
    setTimeout(reset, 200);
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    try {
      const text = await file.text();
      setRows(parseImportCsv(text));
    } catch {
      toast.error(t("parseFailed"));
      setRows([]);
    }
  }

  function onPaste(value: string) {
    setPasteText(value);
    setRows(value.trim() ? parseUrlLines(value) : []);
  }

  async function onSubmit() {
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      const res = await importCrawlSourcesAction(hasCollection ? collectionValue : null, {
        rows: toPayload(validRows),
        startCrawlNow: hasCollection && startMode === "now",
      });
      if (res.failed > 0) {
        toast.warning(
          t("toastDoneWithFailures", {
            created: res.created,
            reused: res.reused,
            failed: res.failed,
          }),
        );
      } else {
        toast.success(t("toastDone", { created: res.created, reused: res.reused }));
      }
      close();
      // Land on the sources list, where new sources (and any live crawl
      // progress from "start crawling now") show immediately.
      router.push("/crawls");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("importFailed"));
      setSubmitting(false);
    }
  }

  const previewRows = rows.slice(0, PREVIEW_LIMIT);

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <Upload className="size-4" strokeWidth={1.75} />
        {openButtonLabel ?? t("openButton")}
      </Button>
      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
        <DialogContent className="flex h-[min(90vh,720px)] max-h-[90vh] flex-col overflow-hidden p-0 sm:max-w-3xl">
          <DialogHeader className="border-border border-b px-5 py-5 pr-12 md:px-7">
            <DialogTitle className="leading-tight">{t("title")}</DialogTitle>
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>

          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 md:px-7 md:py-6">
            <div className="grid gap-6">
              <div className="grid gap-3">
                <Tabs value={tab} onValueChange={(v) => v && setTab(v as "csv" | "paste")}>
                  <TabsList>
                    <TabsTrigger value="csv">{t("tabCsv")}</TabsTrigger>
                    <TabsTrigger value="paste">{t("tabPaste")}</TabsTrigger>
                  </TabsList>
                </Tabs>

                {tab === "csv" ? (
                  <div className="grid gap-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".csv,text/csv"
                      onChange={onFile}
                      className="border-border bg-background file:bg-muted file:text-foreground block w-full cursor-pointer rounded-md border text-sm file:mr-3 file:cursor-pointer file:border-0 file:px-3 file:py-2 file:text-sm"
                    />
                    <p className="text-muted-foreground text-xs">
                      {fileName ? t("fileSelected", { name: fileName }) : t("csvHelp")}
                    </p>
                  </div>
                ) : (
                  <div className="grid gap-2">
                    <Textarea
                      value={pasteText}
                      onChange={(e) => onPaste(e.target.value)}
                      placeholder={t("pastePlaceholder")}
                      rows={6}
                      className="font-mono text-xs"
                    />
                    <p className="text-muted-foreground text-xs">{t("pasteHelp")}</p>
                  </div>
                )}
              </div>

              {rows.length > 0 ? (
                <div className="grid gap-2">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium">
                      {t("parsedSummary", { valid: validRows.length, total: rows.length })}
                    </span>
                    {invalidCount > 0 ? (
                      <Badge variant="outline" className="text-destructive">
                        {t("invalidSummary", { count: invalidCount })}
                      </Badge>
                    ) : null}
                  </div>
                  <div className="border-border max-h-64 overflow-y-auto rounded-md border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>{t("previewUrl")}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {previewRows.map((row, i) => (
                          <TableRow
                            key={`${row.url}-${i}`}
                            className={row.valid ? "" : "opacity-60"}
                          >
                            <TableCell className="max-w-[560px] truncate font-mono text-xs">
                              {row.valid ? null : (
                                <AlertTriangle className="text-destructive mr-1 inline size-3" />
                              )}
                              {row.url || t("previewNoUrl")}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                  {rows.length > PREVIEW_LIMIT ? (
                    <p className="text-muted-foreground text-xs">
                      {t("previewTruncated", { shown: PREVIEW_LIMIT, total: rows.length })}
                    </p>
                  ) : null}
                  <p className="text-muted-foreground text-xs">{t("modeHint")}</p>
                </div>
              ) : null}

              <div className="grid gap-2">
                <Label htmlFor="import-collection">{t("collectionLabel")}</Label>
                <Select value={collectionValue} onValueChange={(v) => v && setCollectionValue(v)}>
                  <SelectTrigger id="import-collection" className="w-full">
                    <SelectValue>
                      {(value: unknown) =>
                        value === NO_COLLECTION
                          ? t("collectionNone")
                          : (availableCollections.find((c) => c.slug === value)?.name ??
                            t("collectionNone"))
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_COLLECTION}>{t("collectionNone")}</SelectItem>
                    {availableCollections.map((c) => (
                      <SelectItem key={c.slug} value={c.slug}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-muted-foreground text-xs">
                  {hasCollection ? t("collectionHelp") : t("collectionNoneHelp")}
                </p>
              </div>

              {hasCollection ? (
                <div className="grid gap-2">
                  <Label>{t("startLabel")}</Label>
                  <RadioGroup
                    value={startMode}
                    onValueChange={(v) => setStartMode(v as "now" | "later")}
                    className="sm:grid-cols-2"
                  >
                    <RadioGroupCard
                      value="later"
                      title={t("startLaterTitle")}
                      description={t("startLaterDesc")}
                    />
                    <RadioGroupCard
                      value="now"
                      title={t("startNowTitle")}
                      description={t("startNowDesc")}
                    />
                  </RadioGroup>
                  {startMode === "now" && validRows.length > 0 ? (
                    <Alert>
                      <AlertTriangle className="size-4" />
                      <AlertDescription className="text-xs">
                        {t("firstCrawlNotice", { count: validRows.length })}
                      </AlertDescription>
                    </Alert>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>

          <div className="bg-muted/50 border-border flex flex-col-reverse gap-2 border-t p-4 sm:flex-row sm:justify-between">
            <Button type="button" variant="ghost" onClick={close}>
              {tCommon("cancel")}
            </Button>
            <Button type="button" disabled={!canSubmit} onClick={onSubmit}>
              {submitting ? t("submitting") : t("submit", { count: validRows.length })}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
