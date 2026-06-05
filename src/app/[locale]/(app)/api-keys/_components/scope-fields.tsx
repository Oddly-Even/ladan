"use client";

import { useTranslations } from "next-intl";

import { Label } from "@/components/ui/label";
import { CAPABILITIES, type Capability } from "@/lib/mcp/tools/capabilities";
import { SelectableList, type SelectableItem } from "./selectable-list";

export type CollectionOption = { id: string; slug: string; name: string };

/**
 * The two caller-scope axes (collections + capabilities) on an api_key, shared
 * by the create wizard and the detail editor so both render identically. Empty
 * selection on either axis means "All" (unrestricted) — the key only ever
 * narrows. Built on the searchable {@link SelectableList} so the collections
 * picker scales to hundreds of rows. The server-side command + per-request
 * enforcement are the real gate; this is the governance/manual surface.
 */
export function ScopeFields({
  collections,
  selectedCollections,
  onToggleCollection,
  selectedCapabilities,
  onToggleCapability,
}: {
  collections: CollectionOption[];
  selectedCollections: Set<string>;
  onToggleCollection: (id: string) => void;
  selectedCapabilities: Set<Capability>;
  onToggleCapability: (cap: Capability) => void;
}) {
  const t = useTranslations("ApiKeys.scope");

  const collectionItems: SelectableItem[] = collections.map((c) => ({
    id: c.id,
    label: c.name,
    sublabel: c.slug,
  }));
  const capabilityItems: SelectableItem[] = CAPABILITIES.map((cap) => ({
    id: cap,
    label: t(`capability.${cap}`),
    sublabel: cap === "file_workbench" ? t("fileWorkbenchHint") : undefined,
  }));

  return (
    <>
      <div className="grid gap-2">
        <Label>{t("collectionsLabel")}</Label>
        <p className="text-muted-foreground text-[11px]">
          {selectedCollections.size === 0 ? t("collectionsAllHint") : t("collectionsSomeHint")}
        </p>
        <SelectableList
          items={collectionItems}
          selected={selectedCollections}
          onToggle={onToggleCollection}
          searchPlaceholder={t("collectionsSearchPlaceholder")}
          emptyText={t("noCollections")}
          noMatchText={t("noCollectionMatch")}
          countLabel={(n) => t("collectionsSelected", { count: n })}
        />
      </div>

      <div className="grid gap-2">
        <Label>{t("capabilitiesLabel")}</Label>
        <p className="text-muted-foreground text-[11px]">
          {selectedCapabilities.size === 0 ? t("capabilitiesAllHint") : t("capabilitiesSomeHint")}
        </p>
        <SelectableList
          items={capabilityItems}
          selected={selectedCapabilities as Set<string>}
          onToggle={(id) => onToggleCapability(id as Capability)}
          searchPlaceholder=""
          emptyText=""
          monoSublabel={false}
          // The bundle set is small + fixed — no search box.
          searchThreshold={Number.POSITIVE_INFINITY}
        />
      </div>
    </>
  );
}
