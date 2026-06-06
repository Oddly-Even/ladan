"use client";

/**
 * Chat playground on the Access grant — the full endpoint playground, relocated
 * here as part of the Access-first redesign (the grant is now the primary test
 * surface). It mirrors the MCP-server detail playground exactly: the "Temp
 * uploads" + session-files boxes inline, and the **floating bottom-right
 * chat-preview** launcher — but everything runs **under this grant's effective
 * scope** (the chat + staging actions thread `apiKeyId`, so the model only ever
 * sees the grant's capabilities over its collections).
 *
 * A grant can reach several endpoints (until Stage 2 collapses them into one
 * universal endpoint), so an endpoint selector picks the target; switching it
 * remounts the session + conversation via the `key` on the session provider.
 */
import { useState } from "react";
import { useTranslations } from "next-intl";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PlaygroundSessionProvider } from "@/app/[locale]/(app)/_components/playground-session-context";
import type { PlaygroundChatModelOption } from "@/app/[locale]/(app)/_components/playground-chat-panel";
import { PlaygroundChatLauncher } from "@/app/[locale]/(app)/_components/playground-chat-launcher";
import { PlaygroundSessionBar } from "@/app/[locale]/(app)/_components/playground-session-bar";
import { PlaygroundStagingPanel } from "@/app/[locale]/(app)/_components/playground-staging-panel";
import { PlaygroundFilesPanel } from "@/app/[locale]/(app)/_components/playground-files-panel";

export type GrantPlaygroundEndpoint = { slug: string; name: string };

export function ApiKeyPlaygroundPanel({
  apiKeyId,
  endpoints,
  completionModels,
}: {
  apiKeyId: string;
  endpoints: GrantPlaygroundEndpoint[];
  completionModels: PlaygroundChatModelOption[];
}) {
  const t = useTranslations("ApiKeys.playground");
  const [slug, setSlug] = useState(endpoints[0]?.slug ?? "");

  if (endpoints.length === 0) return null;

  return (
    <section className="grid gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <div className="grid gap-1">
          <h2 className="text-base font-medium tracking-[-0.01em]">{t("title")}</h2>
          <p className="text-muted-foreground text-[11px] leading-snug">{t("subtitle")}</p>
        </div>
        {endpoints.length > 1 ? (
          <Select value={slug} onValueChange={(v) => setSlug((v as string) ?? "")}>
            <SelectTrigger size="sm" className="w-56 shrink-0">
              <SelectValue placeholder={t("endpointPlaceholder")}>
                {(value: unknown) => endpoints.find((e) => e.slug === value)?.name ?? slug}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {endpoints.map((e) => (
                <SelectItem key={e.slug} value={e.slug}>
                  {e.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
      </div>

      {/* Re-key on the selected endpoint so the session + conversation + the
          floating chat launcher all remount when the operator switches targets. */}
      <PlaygroundSessionProvider key={slug}>
        <div className="grid min-w-0 gap-3">
          <PlaygroundSessionBar />
          <PlaygroundStagingPanel apiKeyId={apiKeyId} />
          <PlaygroundFilesPanel serverSlug={slug} />
        </div>
        <PlaygroundChatLauncher
          serverSlug={slug}
          apiKeyId={apiKeyId}
          completionModels={completionModels}
        />
      </PlaygroundSessionProvider>
    </section>
  );
}
