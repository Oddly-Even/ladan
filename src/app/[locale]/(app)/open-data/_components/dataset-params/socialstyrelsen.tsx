"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";

import {
  socialstyrelsenDimensionsAction,
  socialstyrelsenSubjectsAction,
} from "@/app/actions/sources";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SelectableList } from "@/components/ui/selectable-list";
import { Skeleton } from "@/components/ui/skeleton";
import type { DatasetParamsProps } from "./types";

type SdbDimension = {
  id: string;
  title: string;
  values: { id: number; title: string }[];
};

/**
 * Socialstyrelsen parameters: one subject (ämne) per source, then an optional
 * value filter per dimension of that subject — an empty selection takes every
 * value, so the source works with zero filtering.
 */
export function SocialstyrelsenParams({ open, onChange, initial }: DatasetParamsProps) {
  const t = useTranslations("OpenData.install.dataset");
  const [subjects, setSubjects] = useState<{ id: string; title: string }[] | null>(null);
  const [subject, setSubject] = useState<string | null>(null);
  const [dimensions, setDimensions] = useState<SdbDimension[] | null>(null);
  const [selections, setSelections] = useState<Map<string, Set<string>>>(new Map());
  const [error, setError] = useState(false);
  const dimSeq = useRef(0);
  const subjectSeeded = useRef(false);
  const filtersSeeded = useRef(false);

  // Seed the edit subject once the subject list is loaded — this also kicks off
  // the dimensions fetch; the filter selection is then seeded when they arrive.
  useEffect(() => {
    if (!subjects || subjectSeeded.current || !initial?.subject) return;
    subjectSeeded.current = true;
    pickSubject(initial.subject);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subjects, initial]);

  useEffect(() => {
    if (!dimensions || filtersSeeded.current || !initial?.filters) return;
    filtersSeeded.current = true;
    const sels = new Map<string, Set<string>>();
    for (const [dim, ids] of Object.entries(initial.filters)) {
      sels.set(dim, new Set(ids.map(String)));
    }
    setSelections(sels);
    emit(initial.subject ?? subject, sels);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dimensions, initial]);

  useEffect(() => {
    if (!open || subjects) return;
    let cancelled = false;
    socialstyrelsenSubjectsAction()
      .then((res) => {
        if (!cancelled) setSubjects(res.subjects);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [open, subjects]);

  function emit(subj: string | null, sels: Map<string, Set<string>>) {
    const filters: Record<string, number[]> = {};
    for (const [dim, ids] of sels) {
      // Empty selection means "all values" — omit the dimension entirely.
      if (ids.size > 0) filters[dim] = [...ids].map(Number);
    }
    onChange({
      complete: subj !== null,
      payload: {
        subject: subj ?? undefined,
        ...(Object.keys(filters).length > 0 ? { filters } : {}),
      },
    });
  }

  function pickSubject(id: string) {
    setSubject(id);
    setDimensions(null);
    setSelections(new Map());
    emit(id, new Map());
    const seq = ++dimSeq.current;
    socialstyrelsenDimensionsAction(id)
      .then((res) => {
        if (dimSeq.current !== seq) return;
        setDimensions(res.dimensions);
      })
      .catch(() => {
        if (dimSeq.current !== seq) return;
        setError(true);
      });
  }

  function toggleValue(dim: string, valueId: string) {
    const next = new Map(selections);
    const ids = new Set(next.get(dim) ?? []);
    if (ids.has(valueId)) ids.delete(valueId);
    else ids.add(valueId);
    next.set(dim, ids);
    setSelections(next);
    emit(subject, next);
  }

  if (error) {
    return <p className="text-destructive text-sm">{t("optionsError")}</p>;
  }
  if (!subjects) {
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
        <Label htmlFor="sdbSubject">{t("socialstyrelsen.subjectLabel")}</Label>
        <Select value={subject ?? ""} onValueChange={(v) => v && pickSubject(v as string)}>
          <SelectTrigger id="sdbSubject" className="w-full">
            {/* Base UI Select.Value renders the raw value — map it to the label. */}
            <SelectValue>
              {(v: unknown) =>
                subjects.find((s) => s.id === v)?.title ?? t("socialstyrelsen.subjectPlaceholder")
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {subjects.map((s) => (
              <SelectItem key={s.id} value={s.id}>
                {s.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-muted-foreground text-xs">{t("socialstyrelsen.hint")}</p>
      </div>
      {subject !== null ? (
        !dimensions ? (
          <div
            className="grid gap-2"
            role="status"
            aria-label={t("socialstyrelsen.loadingDimensions")}
          >
            <Skeleton className="h-24 w-full" />
          </div>
        ) : (
          <>
            {dimensions.map((dim) => (
              <div key={dim.id} className="grid gap-2">
                <Label>{dim.title}</Label>
                <SelectableList
                  items={dim.values.map((v) => ({ id: String(v.id), label: v.title }))}
                  selected={selections.get(dim.id) ?? new Set()}
                  onToggle={(id) => toggleValue(dim.id, id)}
                  searchPlaceholder={t("socialstyrelsen.valuesSearch")}
                  emptyText={t("optionsEmpty")}
                  noMatchText={t("optionsNoMatch")}
                  countLabel={(count) => t("selectedCount", { count })}
                />
              </div>
            ))}
            <p className="text-muted-foreground text-xs">{t("socialstyrelsen.dimensionsHint")}</p>
          </>
        )
      ) : null}
    </>
  );
}
