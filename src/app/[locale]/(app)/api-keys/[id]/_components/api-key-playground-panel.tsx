"use client";

/**
 * Chat playground on the Access grant: drives a picked completion model against
 * an endpoint's tools **under this grant's effective scope** (the chat route
 * threads `apiKeyId`, so the model only ever sees the grant's capabilities over
 * its collections). Reuses the endpoint playground's `PlaygroundChatPanel`
 * verbatim — same wire path — wrapped in its own session per endpoint.
 *
 * A grant can reach several endpoints (until Stage 2 collapses them into one
 * universal endpoint), so an endpoint selector picks the target; switching it
 * remounts the session + conversation via the `key`.
 */
import { useState } from "react";
import { useTranslations } from "next-intl";

import { Card } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PlaygroundSessionProvider } from "@/app/[locale]/(app)/_components/playground-session-context";
import {
  PlaygroundChatPanel,
  type PlaygroundChatModelOption,
} from "@/app/[locale]/(app)/mcp-servers/[slug]/_components/playground-chat-panel";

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

      <Card className="flex h-[32rem] max-h-[70vh] flex-col overflow-hidden p-3">
        <PlaygroundSessionProvider key={slug}>
          <PlaygroundChatPanel
            serverSlug={slug}
            apiKeyId={apiKeyId}
            completionModels={completionModels}
          />
        </PlaygroundSessionProvider>
      </Card>
    </section>
  );
}
