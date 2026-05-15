"use client";

import { useState } from "react";
import { Play } from "lucide-react";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SearchHitList } from "./search-hit-list";
import { runToolOnServerAction } from "@/app/actions/tool-playground";
import { SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES } from "@/lib/mcp/tools/search-knowledge-meta";
import type { ToolRunResult } from "@/lib/mcp/tools/run-tool";

/**
 * Operator playground for MCP tools. `mode` is a discriminant so a future
 * Collection-scoped variant slots in without touching the form / result UI
 * — just add a new submit branch.
 *
 * Form input constraints mirror `SearchKnowledgeInputSchema` exactly so
 * client-side rejection matches server-side rejection.
 */
type Mode = {
  kind: "tool";
  serverSlug: string;
  toolName: string;
  toolKind: string;
  description?: string | null;
};

const QUERY_MIN = 1;
const QUERY_MAX = 512;
const TOPK_MIN = 1;
const TOPK_MAX = 25;
const TOPK_DEFAULT = 5;

export function ToolPlaygroundDialog({
  mode,
  open,
  onOpenChange,
}: {
  mode: Mode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [query, setQuery] = useState("");
  const [topK, setTopK] = useState(TOPK_DEFAULT);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ToolRunResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const trimmedQuery = query.trim();
  const queryValid = trimmedQuery.length >= QUERY_MIN && trimmedQuery.length <= QUERY_MAX;

  async function run() {
    if (!queryValid || running) return;
    setRunning(true);
    setError(null);
    try {
      const res = await runToolOnServerAction(mode.serverSlug, mode.toolName, {
        query: trimmedQuery,
        top_k: topK,
      });
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setResult(null);
    } finally {
      setRunning(false);
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    // Cmd/Ctrl-Enter submits — common convention in operator tools.
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void run();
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
              "Manually invoke this tool with a hand-written query. Results show both the formatted JSON the LLM receives and the raw service hits."}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3">
          <div className="grid gap-2">
            <Label htmlFor="playground-query">Query</Label>
            <Textarea
              id="playground-query"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder="e.g. öppettider för biblioteket"
              rows={3}
              maxLength={QUERY_MAX}
            />
            <div className="text-muted-foreground flex items-center justify-between font-mono text-[11px]">
              <span>Cmd/Ctrl + Enter to run</span>
              <span>
                {trimmedQuery.length} / {QUERY_MAX}
              </span>
            </div>
          </div>

          <div className="flex items-end gap-3">
            <div className="grid w-24 gap-2">
              <Label htmlFor="playground-topk">top_k</Label>
              <Input
                id="playground-topk"
                type="number"
                min={TOPK_MIN}
                max={TOPK_MAX}
                value={topK}
                onChange={(e) =>
                  setTopK(
                    Math.min(
                      TOPK_MAX,
                      Math.max(TOPK_MIN, Number.parseInt(e.target.value, 10) || TOPK_DEFAULT),
                    ),
                  )
                }
              />
            </div>
            <Button
              type="button"
              onClick={() => void run()}
              disabled={!queryValid || running}
              className="ml-auto"
            >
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
            <ResultTabs result={result} />
          ) : (
            <p className="text-muted-foreground py-6 text-center text-sm">
              Type a query and press Run.
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ResultTabs({ result }: { result: ToolRunResult }) {
  const llmBytes = new Blob([result.llmView]).size;
  let prettyLlm: string;
  try {
    prettyLlm = JSON.stringify(JSON.parse(result.llmView), null, 2);
  } catch {
    prettyLlm = result.llmView;
  }
  return (
    <Tabs defaultValue="llm" className="gap-3">
      <TabsList>
        <TabsTrigger value="llm">Result (LLM view)</TabsTrigger>
        <TabsTrigger value="hits">Hits (debug) · {result.hits.length}</TabsTrigger>
      </TabsList>
      <TabsContent value="llm" className="grid gap-2">
        <pre className="bg-muted/40 text-foreground/90 overflow-x-auto rounded-md p-3 font-mono text-xs leading-relaxed">
          {prettyLlm}
        </pre>
        <div className="text-muted-foreground text-right font-mono text-[11px]">
          {llmBytes} / {SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES} bytes
        </div>
      </TabsContent>
      <TabsContent value="hits">
        <SearchHitList
          hits={result.hits}
          emptyLabel="No matches. Try a more specific query or confirm the Collection has indexed content."
        />
      </TabsContent>
    </Tabs>
  );
}
