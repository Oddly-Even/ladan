"use client";

import { useMemo, useState } from "react";
import { Play } from "lucide-react";
import { useTranslations } from "next-intl";

import { usePlaygroundSession } from "./playground-session-context";
import { isSessionScopedToolKind as isSessionKind } from "@/lib/mcp/tools/playground-config";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { runToolOnServerAction, uploadToStagingAction } from "@/app/actions/tool-playground";

/**
 * Operator playground for MCP tools. Generic across every tool kind:
 * declares per-kind input fields in `TOOL_KIND_FIELDS`, renders them
 * dynamically, then submits through `runToolOnServerAction` which runs
 * the tool through an in-memory MCP transport.
 *
 * Session-scoped tools (file-workbench's qa / summarize / list_files /
 * delete_file / upload_file) take a synthetic per-dialog session id that
 * the operator can override — defaults to a freshly minted UUID.
 */
type Mode = {
  kind: "tool";
  serverSlug: string;
  toolName: string;
  toolKind: string;
  description?: string | null;
};

type FieldDecl =
  | {
      name: string;
      kind: "textarea";
      label: string;
      placeholder?: string;
      rows?: number;
      max?: number;
    }
  | { name: string; kind: "text"; label: string; placeholder?: string; helpText?: string }
  | { name: string; kind: "number"; label: string; min?: number; max?: number; default: number }
  | { name: string; kind: "select"; label: string; options: string[]; default: string }
  | {
      name: string;
      kind: "lines";
      label: string;
      placeholder?: string;
      rows?: number;
      helpText?: string;
    }
  | { name: string; kind: "files"; label: string; helpText?: string };

/**
 * Per-kind input field declarations. New tool kinds extend this map; the
 * dialog auto-renders. Field names match the tool's Zod input schema —
 * server-side parse is the only validator.
 */
const TOOL_KIND_FIELDS: Record<string, FieldDecl[]> = {
  search_knowledge: [
    {
      name: "query",
      kind: "textarea",
      label: "Query",
      placeholder: "e.g. öppettider för biblioteket",
      rows: 3,
      max: 512,
    },
    { name: "top_k", kind: "number", label: "top_k", min: 1, max: 25, default: 5 },
  ],
  file_workbench_ingest_url: [
    {
      name: "files",
      kind: "files",
      label: "Pick file(s) to upload (optional)",
      helpText:
        "Each picked file is POSTed to /api/uploads (the staging tier); the returned URL is appended to the `urls` list below.",
    },
    {
      name: "urls",
      kind: "lines",
      label: "URLs (one per line, optional)",
      placeholder: "https://example.com/file.pdf\nhttp://localhost:3001/api/files/<uuid>",
      rows: 3,
    },
  ],
  file_workbench_list_files: [],
  file_workbench_delete_file: [
    {
      name: "file_id",
      kind: "text",
      label: "file_id",
      placeholder: "employees.docx#a1b2c3d4-…",
      helpText:
        "Composite from ingest_urls / list_files (looks like 'employees.docx#<uuid>'). Pass it verbatim.",
    },
  ],
  file_workbench_qa: [
    { name: "question", kind: "textarea", label: "Question", rows: 3, max: 2000 },
    {
      name: "file_ids",
      kind: "lines",
      label: "file_ids (one per line)",
      placeholder: "employees.docx#a1b2c3d4-…\nsalaries.docx#e5f6a7b8-…",
      rows: 3,
      helpText: "Each line is a composite file_id from ingest_urls / list_files ('{name}#{uuid}').",
    },
    { name: "top_k", kind: "number", label: "top_k", min: 1, max: 25, default: 8 },
  ],
  file_workbench_summarize: [
    {
      name: "file_id",
      kind: "text",
      label: "file_id",
      placeholder: "employees.docx#a1b2c3d4-…",
      helpText: "Composite from ingest_urls / list_files ('{name}#{uuid}').",
    },
    {
      name: "style",
      kind: "select",
      label: "Style",
      options: ["executive", "bullets", "section_by_section"],
      default: "executive",
    },
  ],
  file_workbench_inspect_table: [
    {
      name: "file_id",
      kind: "text",
      label: "file_id",
      placeholder: "people.csv#a1b2c3d4-…",
      helpText: "Composite from ingest_urls / list_files for a csv/xlsx file ('{name}#{uuid}').",
    },
    {
      name: "sheet",
      kind: "text",
      label: "Sheet (optional, xlsx only)",
      placeholder: "Sheet1",
      helpText: "Sheet name for xlsx files. Omit for csv or to use the first sheet.",
    },
  ],
  file_workbench_query_table: [
    {
      name: "file_id",
      kind: "text",
      label: "file_id",
      placeholder: "people.csv#a1b2c3d4-…",
      helpText: "Composite from ingest_urls / list_files for a csv/xlsx file ('{name}#{uuid}').",
    },
    {
      name: "sql",
      kind: "textarea",
      label: "SQL (the file is exposed as alias `t`)",
      placeholder: "SELECT department, SUM(salary) FROM t GROUP BY 1 ORDER BY 2 DESC",
      rows: 4,
      max: 10_000,
    },
    {
      name: "sheet",
      kind: "text",
      label: "Sheet (optional, xlsx only)",
      placeholder: "Sheet1",
      helpText: "Sheet name for xlsx files. Omit for csv or to use the first sheet.",
    },
  ],
};

type PlaygroundResult = { text: string; isError: boolean };

export function ToolPlaygroundDialog({
  mode,
  open,
  onOpenChange,
}: {
  mode: Mode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("McpServers.playground.dialog");
  const fields = useMemo(() => TOOL_KIND_FIELDS[mode.toolKind] ?? [], [mode.toolKind]);
  const sessionScoped = isSessionKind(mode.toolKind);

  // Shared per-page session id when the dialog is mounted inside a
  // PlaygroundSessionProvider (the server-detail page). When the dialog
  // is used outside one (e.g. from the collection-exposure flow), each
  // dialog mints its own per-instance UUID.
  const sharedSession = usePlaygroundSession();
  const [localSessionId] = useState<string>(() =>
    sessionScoped && !sharedSession ? crypto.randomUUID() : "",
  );
  const sessionId = sharedSession?.sessionId ?? localSessionId;

  // Per-button state — each TestToolButton hosts its own dialog instance,
  // so input values stick between opens of the same tool (operators often
  // re-run with tweaks). The session id is shared; everything else is local.
  const [values, setValues] = useState<Record<string, unknown>>(() => initialValues(fields));
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<PlaygroundResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    if (running) return;
    setRunning(true);
    setError(null);
    try {
      const argsForRun = projectArgs(fields, values);
      if (mode.toolKind === "file_workbench_ingest_url") {
        // Picked files → stage each via `POST /api/uploads`, append the
        // resulting staging URL to the `urls` array. The MCP tool then
        // consumes each URL just like an LLM-driven flow would.
        const picked = values["files"];
        const pickedFiles = Array.isArray(picked) ? (picked as File[]) : [];
        const manualUrls = Array.isArray(argsForRun["urls"])
          ? (argsForRun["urls"] as string[])
          : [];
        const uploadedUrls: string[] = [];
        for (const file of pickedFiles) {
          const fd = new FormData();
          fd.set("file", file);
          const staged = await uploadToStagingAction(fd);
          uploadedUrls.push(staged.url);
        }
        const mergedUrls = [...uploadedUrls, ...manualUrls];
        if (mergedUrls.length === 0) {
          setError(t("pickFileOrUrl"));
          setRunning(false);
          return;
        }
        argsForRun["urls"] = mergedUrls;
        delete argsForRun["files"];
      }
      const res = await runToolOnServerAction({
        serverSlug: mode.serverSlug,
        toolName: mode.toolName,
        args: argsForRun,
        sessionId: sessionScoped ? sessionId : undefined,
      });
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setResult(null);
    } finally {
      setRunning(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-4 sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span className="truncate">{t("title", { toolName: mode.toolName })}</span>
            <Badge variant="outline" className="font-mono">
              {mode.toolKind}
            </Badge>
          </DialogTitle>
          <DialogDescription>{mode.description ?? t("descriptionFallback")}</DialogDescription>
        </DialogHeader>

        <div className="grid gap-3">
          {sessionScoped ? (
            <div className="grid gap-2">
              <Label>{t("sessionIdLabel")}</Label>
              <code className="bg-muted/40 rounded-md px-3 py-2 font-mono text-[12px]">
                {sessionId || (
                  <span className="text-muted-foreground italic">{t("generating")}</span>
                )}
              </code>
              <p className="text-muted-foreground text-[11px]">
                {sharedSession ? t("sharedSessionHint") : t("syntheticSessionHint")}
              </p>
            </div>
          ) : null}

          {fields.length === 0 ? (
            <p className="text-muted-foreground text-[12px] italic">{t("noArgs")}</p>
          ) : (
            fields.map((f) => (
              <FieldRow
                key={f.name}
                field={f}
                value={values[f.name]}
                onChange={(v) => setValues((prev) => ({ ...prev, [f.name]: v }))}
              />
            ))
          )}

          <div className="flex items-center justify-end">
            <Button type="button" onClick={() => void run()} disabled={running}>
              <Play />
              {running ? t("running") : t("run")}
            </Button>
          </div>
        </div>

        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        <div className="-mx-6 flex-1 overflow-y-auto px-6">
          {running ? (
            <div className="grid gap-2 py-4">
              <Skeleton className="h-4 w-1/4" />
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-20 w-full" />
            </div>
          ) : result ? (
            <ResultView result={result} />
          ) : (
            <p className="text-muted-foreground py-6 text-center text-sm">
              {fields.length === 0 ? t("emptyNoArgs") : t("emptyWithArgs")}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function initialValues(fields: FieldDecl[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    if (f.kind === "number") out[f.name] = f.default;
    else if (f.kind === "select") out[f.name] = f.default;
    else if (f.kind === "files") out[f.name] = [] as File[];
    else out[f.name] = "";
  }
  return out;
}

function projectArgs(
  fields: FieldDecl[],
  values: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const v = values[f.name];
    if (f.kind === "lines") {
      const lines =
        typeof v === "string"
          ? v
              .split(/\r?\n/)
              .map((s) => s.trim())
              .filter(Boolean)
          : [];
      out[f.name] = lines;
    } else if (f.kind === "number") {
      const n = typeof v === "number" ? v : Number(v);
      out[f.name] = Number.isFinite(n) ? n : undefined;
    } else if (f.kind === "files") {
      out[f.name] = Array.isArray(v) ? (v as File[]) : [];
    } else {
      out[f.name] = typeof v === "string" ? v : "";
    }
  }
  return out;
}

function FieldRow({
  field,
  value,
  onChange,
}: {
  field: FieldDecl;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  switch (field.kind) {
    case "textarea":
      return (
        <div className="grid gap-2">
          <Label htmlFor={`pf-${field.name}`}>{field.label}</Label>
          <Textarea
            id={`pf-${field.name}`}
            rows={field.rows ?? 3}
            maxLength={field.max}
            placeholder={field.placeholder}
            value={typeof value === "string" ? value : ""}
            onChange={(e) => onChange(e.target.value)}
          />
        </div>
      );
    case "text":
      return (
        <div className="grid gap-2">
          <Label htmlFor={`pf-${field.name}`}>{field.label}</Label>
          <Input
            id={`pf-${field.name}`}
            placeholder={field.placeholder}
            value={typeof value === "string" ? value : ""}
            onChange={(e) => onChange(e.target.value)}
          />
          {field.helpText ? (
            <p className="text-muted-foreground text-[11px]">{field.helpText}</p>
          ) : null}
        </div>
      );
    case "number":
      return (
        <div className="grid w-32 gap-2">
          <Label htmlFor={`pf-${field.name}`}>{field.label}</Label>
          <Input
            id={`pf-${field.name}`}
            type="number"
            min={field.min}
            max={field.max}
            value={typeof value === "number" ? value : (field.default ?? "")}
            onChange={(e) => {
              const n = Number.parseInt(e.target.value, 10);
              onChange(Number.isFinite(n) ? n : field.default);
            }}
          />
        </div>
      );
    case "select":
      return (
        <div className="grid gap-2">
          <Label>{field.label}</Label>
          <Select
            value={typeof value === "string" ? value : field.default}
            onValueChange={(v) => onChange(v)}
          >
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {field.options.map((o) => (
                <SelectItem key={o} value={o}>
                  {o}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      );
    case "lines":
      return (
        <div className="grid gap-2">
          <Label htmlFor={`pf-${field.name}`}>{field.label}</Label>
          <Textarea
            id={`pf-${field.name}`}
            rows={field.rows ?? 3}
            placeholder={field.placeholder}
            value={typeof value === "string" ? value : ""}
            onChange={(e) => onChange(e.target.value)}
            className="font-mono text-[12px]"
          />
          {field.helpText ? (
            <p className="text-muted-foreground text-[11px]">{field.helpText}</p>
          ) : null}
        </div>
      );
    case "files": {
      const files = Array.isArray(value) ? (value as File[]) : [];
      return (
        <div className="grid gap-2">
          <Label htmlFor={`pf-${field.name}`}>{field.label}</Label>
          <Input
            id={`pf-${field.name}`}
            type="file"
            multiple
            onChange={(e) => {
              const list = e.target.files;
              const picked = list ? Array.from(list) : [];
              onChange(picked);
            }}
          />
          {files.length > 0 ? (
            <ul className="text-muted-foreground space-y-1 font-mono text-[11px]">
              {files.map((f, i) => (
                <li key={`${f.name}-${i}`}>
                  {f.name} · {f.size.toLocaleString()} bytes · {f.type || "(no MIME)"}
                </li>
              ))}
            </ul>
          ) : null}
          {field.helpText ? (
            <p className="text-muted-foreground text-[11px]">{field.helpText}</p>
          ) : null}
        </div>
      );
    }
  }
}

function ResultView({ result }: { result: PlaygroundResult }) {
  const t = useTranslations("McpServers.playground.dialog");
  // Try to pretty-print JSON; fall back to raw text for instruction-tool outputs.
  let pretty = result.text;
  try {
    pretty = JSON.stringify(JSON.parse(result.text), null, 2);
  } catch {
    // not JSON — leave as-is
  }
  const bytes = new Blob([result.text]).size;
  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground font-mono text-[11px]">
          {result.isError ? t("isErrorTrue") : t("isErrorFalse")}
        </span>
        <span className="text-muted-foreground text-right font-mono text-[11px]">
          {t("bytesLabel", { bytes })}
        </span>
      </div>
      <pre className="bg-muted/40 text-foreground/90 overflow-x-auto rounded-md p-3 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">
        {pretty}
      </pre>
    </div>
  );
}
