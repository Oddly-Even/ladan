"use client";

/**
 * Try-in-chat playground on the endpoint detail page — the endpoint-side twin
 * of the grant playground (`api-key-playground-panel.tsx`). There the endpoint
 * is selected and the grant is fixed; here the endpoint is fixed and the
 * SCOPE is selected: "Full access" (default) runs the unclamped operator
 * playground, while picking a grant threads its `apiKeyId` so the chat sees
 * exactly what that grant's bearer sees on this endpoint. The chat panel's
 * own model picker covers the completion-model choice. Switching scope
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

export type PlaygroundGrantOption = { id: string; name: string };

// Sentinel for the unclamped operator scope — grant ids are UUIDs, no clash.
const FULL_ACCESS = "full-access";

export function McpServerPlaygroundPanel({
  serverSlug,
  grants,
  completionModels,
}: {
  serverSlug: string;
  grants: PlaygroundGrantOption[];
  completionModels: PlaygroundChatModelOption[];
}) {
  const t = useTranslations("McpServers.playground");
  const [scope, setScope] = useState<string>(FULL_ACCESS);
  const apiKeyId = scope === FULL_ACCESS ? undefined : scope;

  return (
    <section className="grid min-w-0 gap-3">
      <div className="grid gap-1">
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("title")}</h2>
        <p className="text-muted-foreground text-[11px] leading-snug">{t("subtitle")}</p>
      </div>
      {grants.length > 0 ? (
        <Select value={scope} onValueChange={(v) => setScope((v as string) ?? FULL_ACCESS)}>
          <SelectTrigger size="sm" className="w-full">
            <SelectValue>
              {(value: unknown) =>
                value === FULL_ACCESS
                  ? t("fullAccess")
                  : (grants.find((g) => g.id === value)?.name ?? t("scopePlaceholder"))
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={FULL_ACCESS}>{t("fullAccess")}</SelectItem>
            {grants.map((g) => (
              <SelectItem key={g.id} value={g.id}>
                {g.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}

      {/* Re-key on the selected scope so the session + conversation + the
          floating chat launcher all remount when the operator switches the
          active grant. */}
      <PlaygroundSessionProvider key={scope}>
        <div className="grid min-w-0 gap-3">
          <PlaygroundSessionBar />
          <PlaygroundStagingPanel apiKeyId={apiKeyId} />
          <PlaygroundFilesPanel serverSlug={serverSlug} />
        </div>
        <PlaygroundChatLauncher
          serverSlug={serverSlug}
          apiKeyId={apiKeyId}
          completionModels={completionModels}
        />
      </PlaygroundSessionProvider>
    </section>
  );
}
