"use client";

/**
 * Chat playground on the Access grant — the full endpoint playground, relocated
 * here as part of the Access-first redesign (the grant is now the primary test
 * surface). It mirrors the MCP-server detail playground's layout: the effective
 * tools fill the main column with the "Temp uploads" + session-files boxes in a
 * right sidebar. The chat itself lives in the **global chat widget** (app
 * layout): this panel registers the grant + selected endpoint + its session as
 * the widget's impersonation target, so the chat runs **under this grant's
 * effective scope** (the chat + staging actions thread `apiKeyId`, so the model
 * only ever sees the grant's capabilities over its collections).
 *
 * `toolsSlot` is the (server-rendered) effective-tools panel, placed in the left
 * column. It sits outside the session provider so switching the endpoint target
 * only remounts the session-bound sidebar + conversation, not the tools list.
 *
 * A grant can reach several endpoints (one per knowledge base it's wired
 * endpoint), so an endpoint selector picks the target; switching it remounts the
 * session + conversation via the `key` on the session provider.
 */
import type { ReactNode } from "react";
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
import { GlobalChatTargetRegistrar } from "@/app/[locale]/(app)/_components/global-chat/global-chat-target-registrar";
import { PlaygroundSessionBar } from "@/app/[locale]/(app)/_components/playground-session-bar";
import { PlaygroundStagingPanel } from "@/app/[locale]/(app)/_components/playground-staging-panel";
import { PlaygroundFilesPanel } from "@/app/[locale]/(app)/_components/playground-files-panel";

export type GrantPlaygroundEndpoint = { slug: string; name: string };

export function ApiKeyPlaygroundPanel({
  apiKeyId,
  name,
  endpoints,
  toolsSlot,
}: {
  apiKeyId: string;
  /** Grant display name — labels the global chat's impersonation mode. */
  name: string;
  endpoints: GrantPlaygroundEndpoint[];
  toolsSlot: ReactNode;
}) {
  const t = useTranslations("ApiKeys.playground");
  const [slug, setSlug] = useState(endpoints[0]?.slug ?? "");

  if (endpoints.length === 0) return null;

  return (
    <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="min-w-0">{toolsSlot}</div>

      <section className="grid min-w-0 gap-3">
        <div className="grid gap-1">
          <h2 className="text-base font-medium tracking-[-0.01em]">{t("title")}</h2>
          <p className="text-muted-foreground text-[11px] leading-snug">{t("subtitle")}</p>
        </div>
        {endpoints.length > 1 ? (
          <Select value={slug} onValueChange={(v) => setSlug((v as string) ?? "")}>
            <SelectTrigger size="sm" className="w-full">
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

        {/* Re-key on the selected endpoint so the session + conversation (the
            global chat's impersonation panel, re-keyed via the registered
            target) all remount when the operator switches targets. The tools
            panel (left) stays outside this subtree. */}
        <PlaygroundSessionProvider key={slug}>
          <div className="grid min-w-0 gap-3">
            <PlaygroundSessionBar />
            <PlaygroundStagingPanel apiKeyId={apiKeyId} />
            <PlaygroundFilesPanel serverSlug={slug} />
          </div>
          <GlobalChatTargetRegistrar apiKeyId={apiKeyId} grantName={name} endpointSlug={slug} />
        </PlaygroundSessionProvider>
      </section>
    </div>
  );
}
