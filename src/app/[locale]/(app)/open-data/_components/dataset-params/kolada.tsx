"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";

import { koladaDatasetOptionsAction } from "@/app/actions/sources";
import { Label } from "@/components/ui/label";
import { SelectableList } from "@/components/ui/selectable-list";
import { Skeleton } from "@/components/ui/skeleton";
import type { DatasetParamsProps } from "./types";

type KoladaOptions = {
  kpiGroups: { id: string; title: string }[];
  municipalities: { id: string; title: string }[];
};

/** Kolada parameters: municipalities + KPI groups, option lists live from the API. */
export function KoladaParams({ open, onChange, initial }: DatasetParamsProps) {
  const t = useTranslations("OpenData.install.dataset");
  const [options, setOptions] = useState<KoladaOptions | null>(null);
  const [error, setError] = useState(false);
  const [municipalities, setMunicipalities] = useState<Set<string>>(new Set());
  const [kpiGroups, setKpiGroups] = useState<Set<string>>(new Set());
  const seeded = useRef(false);

  // Seed the edit selection once options have loaded (labels resolve from them).
  useEffect(() => {
    if (!options || seeded.current || !initial) return;
    seeded.current = true;
    const munis = new Set(initial.municipalityCodes ?? []);
    const groups = new Set(initial.kpiGroupIds ?? []);
    setMunicipalities(munis);
    setKpiGroups(groups);
    emit(munis, groups);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options, initial]);

  useEffect(() => {
    if (!open || options) return;
    let cancelled = false;
    koladaDatasetOptionsAction()
      .then((res) => {
        if (!cancelled) setOptions(res);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [open, options]);

  function emit(munis: Set<string>, groups: Set<string>) {
    onChange({
      complete: munis.size > 0 && groups.size > 0,
      payload: { municipalityCodes: [...munis], kpiGroupIds: [...groups] },
    });
  }

  function toggleMunicipality(id: string) {
    const next = new Set(municipalities);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setMunicipalities(next);
    emit(next, kpiGroups);
  }

  function toggleKpiGroup(id: string) {
    const next = new Set(kpiGroups);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setKpiGroups(next);
    emit(municipalities, next);
  }

  if (error) {
    return <p className="text-destructive text-sm">{t("optionsError")}</p>;
  }
  if (!options) {
    return (
      <div className="grid gap-2">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }
  return (
    <>
      <div className="grid gap-2">
        <Label>{t("kolada.municipalitiesLabel")}</Label>
        <SelectableList
          items={options.municipalities.map((m) => ({ id: m.id, label: m.title, sublabel: m.id }))}
          selected={municipalities}
          onToggle={toggleMunicipality}
          searchPlaceholder={t("kolada.municipalitiesSearch")}
          emptyText={t("optionsEmpty")}
          noMatchText={t("optionsNoMatch")}
          countLabel={(count) => t("selectedCount", { count })}
        />
      </div>
      <div className="grid gap-2">
        <Label>{t("kolada.kpiGroupsLabel")}</Label>
        <SelectableList
          items={options.kpiGroups.map((g) => ({ id: g.id, label: g.title, sublabel: g.id }))}
          selected={kpiGroups}
          onToggle={toggleKpiGroup}
          searchPlaceholder={t("kolada.kpiGroupsSearch")}
          emptyText={t("optionsEmpty")}
          noMatchText={t("optionsNoMatch")}
          countLabel={(count) => t("selectedCount", { count })}
        />
        <p className="text-muted-foreground text-xs">{t("kolada.kpiGroupsHint")}</p>
      </div>
    </>
  );
}
