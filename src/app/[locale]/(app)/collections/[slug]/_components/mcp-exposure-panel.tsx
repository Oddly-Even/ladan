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
import { NewApiKeyDialog } from "@/app/[locale]/(app)/api-keys/new-api-key-dialog";

type WizardOption = { id: string; slug: string; name: string };
type ScopedKey = { id: string; name: string };

/**
 * Panel on the Collection detail page's MCP tab. Two jobs:
 *   1. List the MCP **endpoint(s)** this Collection is reachable through —
 *      read-only, since a Collection auto-joins its embedding model's universal
 *      endpoint at creation (see `ensureUniversalEndpointForEmbeddingModel`).
 *   2. Let the operator **expose the Collection** by minting an API key (grant)
 *      pre-scoped to it (the wizard is the same `/api-keys` flow, pre-checked),
 *      and see which grants already scope to it.
 */
export function McpExposurePanel({
  servers,
  scopedKeys,
  collectionId,
  wizardServers,
  wizardCollections,
}: {
  servers: McpServerExposingCollection[];
  scopedKeys: ScopedKey[];
  collectionId: string;
  wizardServers: WizardOption[];
  wizardCollections: WizardOption[];
}) {
  const t = useTranslations("Collections.mcpExposure");

  const createGrant = (
    <NewApiKeyDialog
      servers={wizardServers}
      collections={wizardCollections}
      initialCollectionIds={[collectionId]}
      triggerLabel={t("createGrant")}
      triggerSize="sm"
      triggerVariant="outline"
    />
  );

  return (
    <aside className="grid gap-6 lg:sticky lg:top-7 lg:self-start">
      <section className="grid gap-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-foreground text-[13px] font-medium tracking-[-0.005em]">
            {t("title")}
          </h2>
          {servers.length > 0 ? createGrant : null}
        </div>

        {servers.length === 0 ? (
          <Card className="px-4">
            <EmptyState
              size="sm"
              icon={<Plug className="size-4" strokeWidth={1.5} />}
              title={t("emptyTitle")}
              description={t("emptyDescription")}
              primaryAction={createGrant}
            />
          </Card>
        ) : (
          <div className="grid gap-2">
            {servers.map((s) => (
              <ServerCard key={s.id} server={s} />
            ))}
          </div>
        )}
      </section>

      <section className="grid gap-3">
        <h2 className="text-foreground text-[13px] font-medium tracking-[-0.005em]">
          {t("grantsTitle")}
        </h2>
        {scopedKeys.length === 0 ? (
          <p className="text-muted-foreground text-[12px] leading-snug">{t("grantsEmpty")}</p>
        ) : (
          <div className="grid gap-2">
            {scopedKeys.map((key) => (
              <Card
                key={key.id}
                className="flex-row items-center justify-between gap-3 px-4 py-2.5"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span aria-hidden className="bg-brand size-1.5 shrink-0 rounded-full" />
                  <span className="truncate text-[13px] font-medium tracking-[-0.005em]">
                    {key.name}
                  </span>
                  <Badge variant="outline" className="font-mono">
                    api-key
                  </Badge>
                </div>
                <Link
                  href={`/api-keys/${key.id}`}
                  className="text-muted-foreground hover:text-foreground inline-flex shrink-0 items-center gap-1 text-[11px] transition-colors"
                >
                  {t("manageLink")}
                  <ArrowUpRight className="size-3" aria-hidden />
                </Link>
              </Card>
            ))}
          </div>
        )}
      </section>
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
