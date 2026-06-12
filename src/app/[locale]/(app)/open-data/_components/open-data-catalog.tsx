"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Check, Globe, Landmark, Rss, Table2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CATALOG_SECTORS, type CatalogSector } from "@/lib/source-catalog";
import { InstallEntryDialog, type InstallTarget } from "./install-entry-dialog";

/** Serializable catalog entry for the gallery (the full entries stay server-side). */
export type GalleryEntry = {
  id: string;
  kind: "feed" | "crawl" | "dataset";
  provider: string;
  label: string;
  description: string;
  sectors: CatalogSector[];
};

const KIND_ICON = { feed: Rss, crawl: Globe, dataset: Table2 } as const;

/**
 * The källkatalog storefront: sector filter chips + provider-grouped entry
 * cards, always visible (no combobox — the list IS the feedback). Selecting
 * an entry opens the minimal install dialog.
 */
export function OpenDataCatalog({
  entries,
  installedCounts,
  eserviceCount,
  collections,
}: {
  entries: GalleryEntry[];
  installedCounts: Record<string, number>;
  eserviceCount: number;
  collections: { slug: string; name: string }[];
}) {
  const t = useTranslations("OpenData.gallery");
  const [sector, setSector] = useState<CatalogSector | null>(null);
  const [target, setTarget] = useState<InstallTarget | null>(null);

  const filtered = useMemo(
    () => (sector ? entries.filter((e) => e.sectors.includes(sector)) : entries),
    [entries, sector],
  );
  const providers = useMemo(() => {
    const byProvider = new Map<string, GalleryEntry[]>();
    for (const entry of filtered) {
      const list = byProvider.get(entry.provider) ?? [];
      list.push(entry);
      byProvider.set(entry.provider, list);
    }
    return [...byProvider.entries()];
  }, [filtered]);

  const showEservices = sector === null || sector === "kommun";

  return (
    <div className="grid gap-4">
      <div role="group" aria-label={t("sectorFilterAria")} className="flex flex-wrap gap-1.5">
        <Button
          type="button"
          size="sm"
          variant={sector === null ? "secondary" : "ghost"}
          aria-pressed={sector === null}
          onClick={() => setSector(null)}
        >
          {t("sectorAll")}
        </Button>
        {CATALOG_SECTORS.map((s) => (
          <Button
            key={s}
            type="button"
            size="sm"
            variant={sector === s ? "secondary" : "ghost"}
            aria-pressed={sector === s}
            onClick={() => setSector((prev) => (prev === s ? null : s))}
          >
            {t(`sector.${s}`)}
          </Button>
        ))}
      </div>

      <div className="grid gap-5">
        {showEservices ? (
          <section className="grid gap-2">
            <h3 className="text-muted-foreground text-[11px] tracking-wide uppercase">
              {t("eservices.provider")}
            </h3>
            <EntryCard
              icon={Landmark}
              label={t("eservices.label")}
              description={t("eservices.description")}
              installedCount={eserviceCount}
              addLabel={t("add")}
              addedLabel={t("added", { count: eserviceCount })}
              onAdd={() => setTarget({ mode: "eservice" })}
            />
          </section>
        ) : null}

        {providers.map(([provider, providerEntries]) => (
          <section key={provider} className="grid gap-2">
            <h3 className="text-muted-foreground text-[11px] tracking-wide uppercase">
              {provider}
            </h3>
            <div className="grid gap-2">
              {providerEntries.map((entry) => (
                <EntryCard
                  key={entry.id}
                  icon={KIND_ICON[entry.kind]}
                  label={entry.label}
                  description={entry.description}
                  installedCount={installedCounts[entry.id] ?? 0}
                  addLabel={t("add")}
                  addedLabel={t("added", { count: installedCounts[entry.id] ?? 0 })}
                  onAdd={() => setTarget({ mode: "entry", entry })}
                />
              ))}
            </div>
          </section>
        ))}

        {providers.length === 0 && !showEservices ? (
          <p className="text-muted-foreground text-[13px]">{t("emptyFiltered")}</p>
        ) : null}
      </div>

      <InstallEntryDialog
        target={target}
        onClose={() => setTarget(null)}
        collections={collections}
      />
    </div>
  );
}

function EntryCard({
  icon: Icon,
  label,
  description,
  installedCount,
  addLabel,
  addedLabel,
  onAdd,
}: {
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  label: string;
  description: string;
  installedCount: number;
  addLabel: string;
  addedLabel: string;
  onAdd: () => void;
}) {
  return (
    <Card className="flex items-center justify-between gap-3 px-4 py-3">
      <div className="flex min-w-0 items-start gap-3">
        <Icon className="text-muted-foreground mt-0.5 size-4 shrink-0" strokeWidth={1.75} />
        <div className="grid min-w-0 gap-0.5">
          <span className="text-sm font-medium">{label}</span>
          <span className="text-muted-foreground text-xs">{description}</span>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {installedCount > 0 ? (
          <Badge variant="success" className="gap-1">
            <Check className="size-3" />
            {addedLabel}
          </Badge>
        ) : null}
        <Button type="button" size="sm" variant="outline" onClick={onAdd}>
          {addLabel}
        </Button>
      </div>
    </Card>
  );
}
