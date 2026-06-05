"use client";

import { useMemo, useState } from "react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { Search } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Item, ItemActions, ItemContent, ItemTitle } from "@/components/ui/item";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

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

type StatusFilter = "all" | "active" | "revoked" | "scoped";

/**
 * Searchable + filterable api-key list. Keys are minted dynamically (e.g. one
 * per OpenWebUI assistant), so the count grows into the hundreds — filtering is
 * client-side over the already-loaded rows (fast at this scale; revisit with a
 * server query if it ever reaches thousands). Search matches name + token
 * preview; the status select narrows by lifecycle / scoped-ness.
 */
export function ApiKeysBrowser({ keys }: { keys: ApiKeyListRow[] }) {
  const t = useTranslations("ApiKeys");
  const fmt = useFormatter();
  // Client components have no request-time "now" — pass one explicitly so
  // relativeTime is deterministic (and doesn't warn about the env fallback).
  const now = useNow();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");

  // This Select primitive renders the raw value unless given a value→label
  // mapper child (see the template picker), so resolve labels up front.
  const statusLabels: Record<StatusFilter, string> = {
    all: t("list.filterAll"),
    active: t("list.filterActive"),
    revoked: t("list.filterRevoked"),
    scoped: t("list.filterScoped"),
  };

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return keys.filter((k) => {
      if (needle && !`${k.name} ${k.tokenPreview}`.toLowerCase().includes(needle)) return false;
      if (status === "active" && k.revoked) return false;
      if (status === "revoked" && !k.revoked) return false;
      if (status === "scoped" && k.capabilityCount === null && k.collectionCount === 0)
        return false;
      return true;
    });
  }, [keys, query, status]);

  return (
    <div className="grid gap-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
            aria-hidden
          />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("list.searchPlaceholder")}
            className="pl-9"
            aria-label={t("list.searchPlaceholder")}
          />
        </div>
        <Select value={status} onValueChange={(v) => v && setStatus(v as StatusFilter)}>
          <SelectTrigger className="sm:w-48">
            <SelectValue>
              {(v: unknown) => statusLabels[(v as StatusFilter) ?? "all"] ?? statusLabels.all}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{statusLabels.all}</SelectItem>
            <SelectItem value="active">{statusLabels.active}</SelectItem>
            <SelectItem value="revoked">{statusLabels.revoked}</SelectItem>
            <SelectItem value="scoped">{statusLabels.scoped}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="text-muted-foreground font-mono text-[11px]">
        {t("list.resultCount", { shown: filtered.length, total: keys.length })}
      </div>

      {filtered.length === 0 ? (
        <p className="border-border-subtle text-muted-foreground rounded-lg border border-dashed px-3 py-10 text-center text-[13px]">
          {t("list.noMatches")}
        </p>
      ) : (
        <div className="grid gap-3">
          {filtered.map((k) => (
            <Item
              key={k.id}
              variant="outline"
              interactive
              render={<Link href={`/api-keys/${k.id}`} />}
            >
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
      )}
    </div>
  );
}
