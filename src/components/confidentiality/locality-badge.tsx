"use client";

import { useTranslations } from "next-intl";
import { Cloud } from "lucide-react";
import { LabelBadge } from "@/components/lattice/label-badge";
import { DATA_LOCALITIES, type DataLocality } from "@/lib/confidentiality/levels";

export { DATA_LOCALITIES, type DataLocality };

/** Returns a `(locality) => localized label` mapper for the `Confidentiality` namespace. */
export function useLocalityLabel(): (locality: DataLocality) => string {
  const t = useTranslations("Confidentiality");
  return (locality: DataLocality) => t(`locality.${locality}`);
}

/**
 * Data-locality / trust badge for a provider credential. `external` carries a
 * cloud glyph as a quiet "data leaves your infrastructure" marker; trusted
 * localities read as plain chrome.
 */
export function LocalityBadge({
  locality,
  className,
}: {
  locality: DataLocality;
  className?: string;
}) {
  const label = useLocalityLabel();
  return (
    <LabelBadge
      label={label(locality)}
      className={className}
      icon={locality === "external" ? <Cloud className="size-3" strokeWidth={1.75} /> : null}
    />
  );
}
