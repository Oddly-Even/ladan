"use client";

/**
 * "Test this service" — inspect and call the tools a channel actually serves,
 * without installing an external client.
 *
 * The list is the EFFECTIVE surface: the service's runtime policy resolved over
 * this channel's grant ceiling, the same three inputs `/mcp/runtime/{ref}` uses.
 * So a tool missing here is a tool the integration will not see either, which is
 * the question an operator is usually asking when they open this.
 *
 * Available on every channel, not only the managed ones — a direct-MCP or public
 * channel has no destination to "open", and those were exactly the channels with
 * no way to check anything before.
 */
import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { FlaskConical } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { serviceChannelToolsAction } from "@/app/actions/api-key-playground";
import { TestToolButton } from "@/app/[locale]/(app)/_components/test-tool-button";
import { PlaygroundSessionProvider } from "@/app/[locale]/(app)/_components/playground-session-context";
import type { EffectiveTool } from "@/lib/mcp/effective-tools";

export function ServiceChannelTest({
  serviceSlug,
  apiKeyId,
  channelLabel,
}: {
  serviceSlug: string;
  /** The channel's grant — what makes the run resolve THIS channel's surface. */
  apiKeyId: string;
  channelLabel: string;
}) {
  const t = useTranslations("Services.channelTest");
  const [open, setOpen] = useState(false);
  const [tools, setTools] = useState<EffectiveTool[] | null>(null);
  const [pending, startTransition] = useTransition();

  function load() {
    setOpen(true);
    if (tools !== null) return;
    startTransition(async () => {
      try {
        setTools(await serviceChannelToolsAction(apiKeyId));
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
        setOpen(false);
      }
    });
  }

  return (
    <>
      <Button type="button" variant="ghost" size="sm" onClick={load}>
        <FlaskConical className="size-3.5" aria-hidden />
        {t("trigger")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("title", { channel: channelLabel })}</DialogTitle>
            <DialogDescription>{t("lede")}</DialogDescription>
          </DialogHeader>
          <PlaygroundSessionProvider>
            <div className="max-h-[60vh] overflow-y-auto">
              {pending || tools === null ? (
                <div className="grid gap-2">
                  <Skeleton className="h-10" />
                  <Skeleton className="h-10" />
                  <Skeleton className="h-10" />
                </div>
              ) : tools.length === 0 ? (
                <p className="text-muted-foreground py-6 text-center text-[13px]">{t("empty")}</p>
              ) : (
                <ul className="divide-border-subtle grid divide-y">
                  {tools.map((tool) => (
                    <li key={tool.name} className="flex items-start justify-between gap-3 py-2.5">
                      <div className="grid min-w-0 gap-0.5">
                        <span className="flex items-center gap-2 font-mono text-[12px]">
                          {tool.name}
                          <Badge variant="soft" className="font-mono text-[10px]">
                            {tool.kind}
                          </Badge>
                        </span>
                        <p className="text-muted-foreground line-clamp-2 text-[11.5px] leading-snug">
                          {tool.description}
                        </p>
                      </div>
                      <TestToolButton
                        serverSlug={serviceSlug}
                        toolName={tool.name}
                        toolKind={tool.kind}
                        description={tool.description}
                        apiKeyId={apiKeyId}
                        variant="outline"
                        size="sm"
                      />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </PlaygroundSessionProvider>
          <p className="text-muted-foreground text-[11.5px] leading-relaxed">
            {t("footnote", { count: tools?.length ?? 0 })}
          </p>
        </DialogContent>
      </Dialog>
    </>
  );
}
