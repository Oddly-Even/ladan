"use client";

import { useMemo, useState } from "react";
import { Play } from "lucide-react";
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
  runToolOnServerAction,
  presignFileForPlaygroundAction,
} from "@/app/actions/tool-playground";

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
  | { name: string; kind: "text"; label: string; placeholder?: string }
  | { name: string; kind: "number"; label: string; min?: number; max?: number; default: number }
  | { name: string; kind: "select"; label: string; options: string[]; default: string }
  | { name: string; kind: "lines"; label: string; placeholder?: string; rows?: number }
  | { name: string; kind: "file"; label: string; helpText?: string };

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
      name: "file",
      kind: "file",
      label: "File (mimics prod: uploads to MinIO + mints presigned URL)",
      helpText:
        "Picking a file uploads it to a transient bucket prefix and mints a 5-min presigned GET URL, then calls ingest_url(url) — same path eneo would use.",
    },
    {
      name: "url",
      kind: "text",
      label: "Or paste an HTTPS URL directly",
      placeholder: "https://example.com/file.pdf",
    },
    {
      name: "filename",
      kind: "text",
      label: "Filename override (optional)",
      placeholder: "report.pdf",
    },
  ],
  file_workbench_list_files: [],
  file_workbench_delete_file: [
    {
      name: "file_id",
      kind: "text",
      label: "file_id",
      placeholder: "uuid returned by upload_file",
    },
  ],
  file_workbench_qa: [
    { name: "question", kind: "textarea", label: "Question", rows: 3, max: 2000 },
    {
      name: "file_ids",
      kind: "lines",
      label: "file_ids (one per line)",
      placeholder: "uuid-1\nuuid-2",
      rows: 3,
    },
    { name: "top_k", kind: "number", label: "top_k", min: 1, max: 25, default: 8 },
  ],
  file_workbench_summarize: [
    { name: "file_id", kind: "text", label: "file_id" },
    {
      name: "style",
      kind: "select",
      label: "Style",
      options: ["executive", "bullets", "section_by_section"],
      default: "executive",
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
      // Special case: ingest_url's file picker is a convenience that mimics
      // the prod flow (host uploads to its bucket, mints signed URL, hands
      // URL to MCP). We upload to a transient prefix + presign here so the
      // dialog still calls the MCP tool with a URL — same wire path the
      // LLM would use in production.
      let argsForRun = projectArgs(fields, values);
      if (mode.toolKind === "file_workbench_ingest_url") {
        const file = values["file"];
        const manualUrl =
          typeof argsForRun["url"] === "string" ? (argsForRun["url"] as string).trim() : "";
        if (file instanceof File) {
          const fd = new FormData();
          fd.set("file", file);
          const presigned = await presignFileForPlaygroundAction(fd);
          argsForRun = { ...argsForRun, url: presigned.url };
          delete argsForRun["file"];
        } else if (manualUrl) {
          // Use the manually-pasted URL as-is.
          delete argsForRun["file"];
        } else {
          setError("Pick a file or paste a URL.");
          setRunning(false);
          return;
        }
        // Strip empty filename — let the server fall back to URL/Content-Disposition.
        if (!argsForRun["filename"]) delete argsForRun["filename"];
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
            <span className="truncate">Test · {mode.toolName}</span>
            <Badge variant="outline" className="font-mono">
              {mode.toolKind}
            </Badge>
          </DialogTitle>
          <DialogDescription>
            {mode.description ??
              "Manually invoke this tool through the in-memory MCP transport. Same code path as production — just different transport."}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3">
          {sessionScoped ? (
            <div className="grid gap-2">
              <Label>Mcp-Session-Id</Label>
              <code className="bg-muted/40 rounded-md px-3 py-2 font-mono text-[12px]">
                {sessionId || <span className="text-muted-foreground italic">Generating…</span>}
              </code>
              <p className="text-muted-foreground text-[11px]">
                {sharedSession
                  ? "Shared with every Test on this server. Regenerate or copy it from the bar above."
                  : "Synthetic per-dialog session — open the server's detail page to share one session across all Test dialogs."}
              </p>
            </div>
          ) : null}

          {fields.length === 0 ? (
            <p className="text-muted-foreground text-[12px] italic">
              This tool takes no arguments. Click Run.
            </p>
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
              {running ? "Running…" : "Run"}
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
              {fields.length === 0 ? "Click Run." : "Fill the inputs and press Run."}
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
          <Label htmlFor={`pf-${field.name}`}>{field.label}</Label>
          <select
            id={`pf-${field.name}`}
            value={typeof value === "string" ? value : field.default}
            onChange={(e) => onChange(e.target.value)}
            className="border-border bg-background h-9 rounded-md border px-3 text-sm"
          >
            {field.options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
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
        </div>
      );
    case "file": {
      const file = value instanceof File ? value : null;
      return (
        <div className="grid gap-2">
          <Label htmlFor={`pf-${field.name}`}>{field.label}</Label>
          <Input
            id={`pf-${field.name}`}
            type="file"
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              onChange(f);
            }}
          />
          {file ? (
            <p className="text-muted-foreground font-mono text-[11px]">
              {file.name} · {file.size.toLocaleString()} bytes · {file.type || "(no MIME)"}
            </p>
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
          {result.isError ? "isError: true" : "isError: false"}
        </span>
        <span className="text-muted-foreground text-right font-mono text-[11px]">
          {bytes} bytes
        </span>
      </div>
      <pre className="bg-muted/40 text-foreground/90 overflow-x-auto rounded-md p-3 font-mono text-xs leading-relaxed">
        {pretty}
      </pre>
    </div>
  );
}
