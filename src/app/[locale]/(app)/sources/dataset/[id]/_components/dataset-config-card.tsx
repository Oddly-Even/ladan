"use client";

import { useState } from "react";
import { Pencil } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DatasetWizardDialog,
  type EditDatasetTarget,
} from "@/app/[locale]/(app)/open-data/_components/install-entry-dialog";

/** Provider ids are proper nouns — displayed verbatim, not translated. */
const PROVIDER_LABEL: Record<string, string> = {
  kolada: "Kolada",
  scb: "SCB",
  socialstyrelsen: "Socialstyrelsen",
};

/**
 * Provider-parameter summary for a dataset source with an inline edit flow —
 * reuses the /open-data install wizard's edit mode so the two surfaces can
 * never drift.
 */
export function DatasetConfigCard({ edit }: { edit: EditDatasetTarget }) {
  const t = useTranslations("Sources.dataset.config");
  const [editing, setEditing] = useState(false);

  const rows: { label: string; value: string }[] = [
    { label: t("provider"), value: PROVIDER_LABEL[edit.provider] ?? edit.provider },
  ];
  const { municipalityCodes, kpiGroupIds, tableIds, subject, filters } = edit.initial;
  if (municipalityCodes?.length)
    rows.push({
      label: t("municipalities"),
      value: t("municipalitiesCount", { count: municipalityCodes.length }),
    });
  if (kpiGroupIds?.length)
    rows.push({ label: t("kpiGroups"), value: t("kpiGroupsCount", { count: kpiGroupIds.length }) });
  if (tableIds?.length)
    rows.push({ label: t("tables"), value: t("tablesCount", { count: tableIds.length }) });
  if (subject) rows.push({ label: t("subject"), value: subject });
  if (filters && Object.keys(filters).length > 0)
    rows.push({
      label: t("filters"),
      value: t("filtersCount", { count: Object.keys(filters).length }),
    });

  return (
    <Card className="grid gap-4 p-5">
      <div className="flex items-start justify-between gap-3">
        <dl className="grid gap-2">
          {rows.map((row) => (
            <div key={row.label} className="grid grid-cols-[10rem_minmax(0,1fr)] gap-2 text-sm">
              <dt className="text-muted-foreground">{row.label}</dt>
              <dd className="font-medium">{row.value}</dd>
            </div>
          ))}
        </dl>
        <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
          <Pencil />
          {t("edit")}
        </Button>
      </div>

      <DatasetWizardDialog
        install={null}
        edit={editing ? edit : null}
        onClose={() => setEditing(false)}
        collections={[]}
      />
    </Card>
  );
}
