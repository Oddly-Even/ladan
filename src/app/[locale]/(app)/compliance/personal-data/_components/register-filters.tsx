"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Search } from "lucide-react";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { PII_KINDS, type PiiKind } from "@/lib/pii/kinds";

/**
 * Register filter bar: kind chips + value substring search. Both write
 * querystring state (kind / q) so the server component re-queries; changing a
 * filter drops the page and the drill-down selection on purpose.
 */
export function RegisterFilters({ kind, search }: { kind: PiiKind | null; search: string | null }) {
  const t = useTranslations("Compliance");
  const router = useRouter();
  const [query, setQuery] = useState(search ?? "");

  function navigate(nextKind: PiiKind | null, nextSearch: string) {
    const params = new URLSearchParams();
    if (nextKind) params.set("kind", nextKind);
    if (nextSearch.trim()) params.set("q", nextSearch.trim());
    const qs = params.toString();
    router.push(qs ? `/compliance/personal-data?${qs}` : "/compliance/personal-data");
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex items-center gap-1">
        <FilterChip active={kind === null} onClick={() => navigate(null, query)}>
          {t("filters.all")}
        </FilterChip>
        {PII_KINDS.map((k) => (
          <FilterChip key={k} active={kind === k} onClick={() => navigate(k, query)}>
            {t(`kinds.${k}`)}
          </FilterChip>
        ))}
      </div>
      <form
        className="relative ml-auto w-full sm:w-64"
        onSubmit={(e) => {
          e.preventDefault();
          navigate(kind, query);
        }}
      >
        <Search
          className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2"
          aria-hidden
        />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("filters.searchPlaceholder")}
          aria-label={t("filters.searchLabel")}
          className="h-8 pl-8 text-[12px]"
        />
      </form>
    </div>
  );
}

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant={active ? "secondary" : "ghost"}
      className={cn("h-7 px-2.5 text-[12px]", active ? "" : "text-muted-foreground")}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}
