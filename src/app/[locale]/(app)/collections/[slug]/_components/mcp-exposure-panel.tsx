"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Check, Copy, Plug, ArrowUpRight } from "lucide-react";
import { useTranslations } from "next-intl";

import { Link } from "@/i18n/navigation";

import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { cn } from "@/lib/utils";
import type { McpServerExposingCollection } from "@/lib/mcp/mcp-servers";

/**
 * Side panel on the Collection detail page — a **read-only** view of the MCP
 * endpoint(s) this Collection is reachable through. Exposure is no longer a
 * manual per-collection step: a Collection automatically joins its embedding
 * model's **universal endpoint** at creation (see
 * `ensureUniversalEndpointForEmbeddingModel`), so there is nothing to "expose".
 * The "Manage →" link navigates to the endpoint's detail page.
 */
export function McpExposurePanel({ servers }: { servers: McpServerExposingCollection[] }) {
  const t = useTranslations("Collections.mcpExposure");

  return (
    <aside className="grid gap-3 lg:sticky lg:top-7 lg:self-start">
      <div className="flex items-baseline justify-between">
        <h2 className="text-foreground text-[13px] font-medium tracking-[-0.005em]">
          {t("title")}
        </h2>
        {servers.length > 0 ? (
          <span className="text-muted-foreground text-[11px]">
            {t("serverCount", { count: servers.length })}
          </span>
        ) : null}
      </div>

      {servers.length === 0 ? (
        <Card className="px-4">
          <EmptyState
            size="sm"
            icon={<Plug className="size-4" strokeWidth={1.5} />}
            title={t("emptyTitle")}
            description={t("emptyDescription")}
          />
        </Card>
      ) : (
        <div className="grid gap-2">
          {servers.map((s) => (
            <ServerCard key={s.id} server={s} />
          ))}
        </div>
      )}
    </aside>
  );
}

function ServerCard({ server }: { server: McpServerExposingCollection }) {
  const t = useTranslations("Collections.mcpExposure");
  const [copied, setCopied] = useState(false);

  async function copyEndpoint() {
    try {
      await navigator.clipboard.writeText(server.mcpEndpoint);
      setCopied(true);
      toast.success(t("toastCopied"));
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error(t("toastCopyFailed"));
    }
  }

  return (
    <Card className="grid gap-3 px-4 py-3">
      <div className="grid gap-1">
        <div className="flex items-center gap-2">
          <span aria-hidden className="bg-brand size-1.5 shrink-0 rounded-full" />
          <span className="truncate text-[13px] font-medium tracking-[-0.005em]">
            {server.name}
          </span>
        </div>
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
          <code className="truncate font-mono">{server.slug}</code>
          <Badge variant="outline" className="font-mono">
            {server.authMode === "oauth" ? "oauth" : "api-key"}
          </Badge>
        </div>
      </div>

      <button
        type="button"
        onClick={copyEndpoint}
        title={server.mcpEndpoint}
        className={cn(
          "group border-border-subtle bg-surface-1 hover:bg-surface-2 flex min-w-0 items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-left text-[11px] transition-colors duration-150 ease-[var(--ease-out-quart)]",
        )}
      >
        <code className="text-foreground min-w-0 flex-1 truncate font-mono">
          {server.mcpEndpoint}
        </code>
        {copied ? (
          <Check className="text-success size-3 shrink-0" aria-hidden />
        ) : (
          <Copy
            className="text-muted-foreground group-hover:text-foreground size-3 shrink-0 transition-colors"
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
        href={`/mcp-servers/${server.slug}`}
        className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-[11px] transition-colors"
      >
        {t("manageLink")}
        <ArrowUpRight className="size-3" aria-hidden />
      </Link>
    </Card>
  );
}
