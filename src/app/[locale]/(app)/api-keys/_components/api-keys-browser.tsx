"use client";

import { useFormatter, useNow, useTranslations } from "next-intl";

import { Link } from "@/i18n/navigation";
import { Item, ItemActions, ItemContent, ItemTitle } from "@/components/ui/item";
import { Badge } from "@/components/ui/badge";
import type { ApiKeyListRow } from "./api-key-row";

export type { ApiKeyListRow } from "./api-key-row";

/**
 * Presentational card list for grants. Search / filters / grouping live in the
 * shared `ListFilterControls` toolbar (URL-driven, applied server-side), so
 * this component just renders the already-filtered rows it is handed — either a
 * flat page (groupBy=none) or the rows lazily loaded inside an expanded group.
 * It stays a client component only because relative-time formatting needs a
 * client `now`.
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
            {k.tags.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1">
                {k.tags.map((tag) => (
                  <Badge key={tag.key} variant="tag" className="text-[10px]">
                    {tag.label}
                  </Badge>
                ))}
              </div>
            ) : null}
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
