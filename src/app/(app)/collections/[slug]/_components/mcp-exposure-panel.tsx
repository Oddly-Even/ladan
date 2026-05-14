"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, Copy, Plug, ArrowUpRight } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { cn } from "@/lib/utils";
import { exposeCollectionAsMcpAction } from "@/app/actions/expose-collection";
import type { McpServerExposingCollection } from "@/lib/mcp/mcp-servers";

/**
 * Side panel shown on the Collection detail page. Lists every MCP server
 * exposing this Collection (matched by `mcp_server_tool.config.collectionId`)
 * and offers a one-click "Expose as MCP" action when none exist yet.
 *
 * Read-only: managing tools happens on `/mcp-servers#server-{id}` — the
 * "Manage →" link jumps to the exact server card there.
 */
export function McpExposurePanel({
  collectionSlug,
  servers,
}: {
  collectionSlug: string;
  servers: McpServerExposingCollection[];
}) {
  const router = useRouter();
  const [bearerReveal, setBearerReveal] = useState<{
    endpoint: string;
    token: string;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onExpose() {
    setSubmitting(true);
    try {
      const result = await exposeCollectionAsMcpAction(collectionSlug);
      setBearerReveal({ endpoint: result.mcpEndpoint, token: result.mcpBearerToken });
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to expose Collection");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <aside className="grid gap-3 lg:sticky lg:top-7">
      <div className="flex items-baseline justify-between">
        <h2 className="text-[13px] font-medium tracking-[-0.005em] text-foreground">
          MCP exposure
        </h2>
        {servers.length > 0 ? (
          <span className="text-[11px] text-muted-foreground">
            {servers.length} {servers.length === 1 ? "server" : "servers"}
          </span>
        ) : null}
      </div>

      {servers.length === 0 ? (
        <Card className="px-4">
          <EmptyState
            size="sm"
            icon={<Plug className="size-4" strokeWidth={1.5} />}
            title="Not exposed yet"
            description="Create an MCP server pinned to this Collection. AI agents that connect with the issued bearer token will be able to call search_knowledge against it."
            primaryAction={
              <Button onClick={onExpose} disabled={submitting} size="sm">
                {submitting ? "Exposing…" : "+ Expose as MCP"}
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="grid gap-2">
          {servers.map((s) => (
            <ServerCard key={s.id} server={s} />
          ))}
        </div>
      )}

      <Dialog
        open={!!bearerReveal}
        onOpenChange={(o) => (!o ? setBearerReveal(null) : undefined)}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>MCP server created</DialogTitle>
            <DialogDescription>
              Copy the bearer token now — it's the only time it's shown. Lost it? Delete the
              server and re-expose.
            </DialogDescription>
          </DialogHeader>
          {bearerReveal ? (
            <Alert>
              <AlertDescription className="grid gap-3 text-xs">
                <div>
                  <div className="text-muted-foreground">MCP endpoint</div>
                  <code className="break-all font-mono">{bearerReveal.endpoint}</code>
                </div>
                <div>
                  <div className="text-muted-foreground">Bearer token</div>
                  <code className="break-all font-mono">{bearerReveal.token}</code>
                </div>
              </AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <Button onClick={() => setBearerReveal(null)}>I've saved it</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </aside>
  );
}

function ServerCard({ server }: { server: McpServerExposingCollection }) {
  const [copied, setCopied] = useState(false);

  async function copyEndpoint() {
    try {
      await navigator.clipboard.writeText(server.mcpEndpoint);
      setCopied(true);
      toast.success("Endpoint copied");
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Copy failed");
    }
  }

  return (
    <Card className="grid gap-3 px-4 py-3">
      <div className="grid gap-1">
        <div className="flex items-center gap-2">
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-brand" />
          <span className="truncate text-[13px] font-medium tracking-[-0.005em]">
            {server.name}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
          <code className="truncate font-mono">{server.slug}</code>
          <Badge variant="outline" className="font-mono">
            …{server.mcpTokenPreview}
          </Badge>
        </div>
      </div>

      <button
        type="button"
        onClick={copyEndpoint}
        title={server.mcpEndpoint}
        className={cn(
          "group flex min-w-0 items-center justify-between gap-2 rounded-md border border-border-subtle bg-surface-1 px-2 py-1.5 text-left text-[11px] transition-colors duration-150 ease-[var(--ease-out-quart)] hover:bg-surface-2",
        )}
      >
        <code className="min-w-0 flex-1 truncate font-mono text-foreground">
          {server.mcpEndpoint}
        </code>
        {copied ? (
          <Check className="size-3 shrink-0 text-success" aria-hidden />
        ) : (
          <Copy
            className="size-3 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
            aria-hidden
          />
        )}
      </button>

      <div className="flex flex-wrap items-center gap-1.5">
        {server.tools.map((t) => (
          <Badge key={t.id} variant="soft" className="font-mono">
            {t.toolName}
          </Badge>
        ))}
      </div>

      <Link
        href={`/mcp-servers#server-${server.id}`}
        className="inline-flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
      >
        Manage
        <ArrowUpRight className="size-3" aria-hidden />
      </Link>
    </Card>
  );
}
