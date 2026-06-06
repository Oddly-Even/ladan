"use client";

import { useFormatter, useNow, useTranslations } from "next-intl";

import { Link } from "@/i18n/navigation";
import { Item, ItemActions, ItemContent, ItemTitle } from "@/components/ui/item";
import { Badge } from "@/components/ui/badge";

/**
 * Serializable api-key row for the list. Counts (not id arrays) so the payload
 * stays small even with hundreds of keys; dates as ISO strings so they cross
 * the RSC boundary cleanly and format client-side via `useFormatter`.
 */
export type ApiKeyListRow = {
  id: string;
  name: string;
  tokenPreview: string;
  scopeKind: "all" | "restricted";
  mcpServerCount: number;
  apiAccess: boolean;
  capabilityCount: number | null;
  collectionCount: number;
  createdAt: string;
  lastUsedAt: string | null;
  revoked: boolean;
};

/**
 * Presentational card list for grants. Search / status / sort live in the
 * shared `ListFilterControls` toolbar (URL-driven, applied server-side), so
 * this component just renders the already-filtered, already-sorted rows. It
 * stays a client component only because relative-time formatting needs a
 * client `now` — keys are minted dynamically (one per OpenWebUI assistant), so
 * the count grows into the hundreds, which the in-memory server sort handles
 * fine at this scale.
 */
export function ApiKeyCards({ keys }: { keys: ApiKeyListRow[] }) {
  const t = useTranslations("ApiKeys");
  const fmt = useFormatter();
  // Client components have no request-time "now" — pass one explicitly so
  // relativeTime is deterministic (and doesn't warn about the env fallback).
  const now = useNow();

  return (
    <div className="grid gap-3">
      {keys.map((k) => (
        <Item key={k.id} variant="outline" interactive render={<Link href={`/api-keys/${k.id}`} />}>
          <ItemContent className="gap-2">
            <ItemTitle className="text-foreground line-clamp-none tracking-[-0.005em]">
              {k.name}
            </ItemTitle>
            <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[12px]">
              <span>{t("list.preview", { token: k.tokenPreview })}</span>
              <span aria-hidden>·</span>
              <span>
                {t("list.created", {
                  date: fmt.dateTime(new Date(k.createdAt), { dateStyle: "short" }),
                })}
              </span>
              <span aria-hidden>·</span>
              <span>
                {k.lastUsedAt
                  ? t("list.lastUsed", { date: fmt.relativeTime(new Date(k.lastUsedAt), now) })
                  : t("list.lastUsedNever")}
              </span>
            </div>
          </ItemContent>
          <ItemActions className="self-start">
            {k.revoked ? (
              <Badge variant="outline" className="font-mono text-[10px]">
                {t("list.revoked")}
              </Badge>
            ) : null}
            <Badge variant="soft" className="font-mono text-[11px]">
              {k.scopeKind === "all"
                ? t("list.scopeAll")
                : t("list.scopeRestrictedCount", { count: k.mcpServerCount })}
            </Badge>
            {k.capabilityCount !== null ? (
              <Badge variant="soft" className="font-mono text-[11px]">
                {t("scope.capabilitiesCount", { count: k.capabilityCount })}
              </Badge>
            ) : null}
            {k.collectionCount > 0 ? (
              <Badge variant="soft" className="font-mono text-[11px]">
                {t("scope.collectionsCount", { count: k.collectionCount })}
              </Badge>
            ) : null}
            {k.apiAccess ? (
              <Badge variant="soft" className="font-mono text-[11px]">
                {t("list.scopeApi")}
              </Badge>
            ) : null}
          </ItemActions>
        </Item>
      ))}
    </div>
  );
}
