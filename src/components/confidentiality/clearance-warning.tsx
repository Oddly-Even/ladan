"use client";

import { useTranslations } from "next-intl";
import { ShieldAlert } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { useSensitivityLabel } from "@/components/confidentiality/sensitivity-badge";
import { useLocalityLabel } from "@/components/confidentiality/locality-badge";
import type { ClearanceVerdict } from "@/lib/confidentiality/gate";

/**
 * Advisory banner shown wherever a model picker meets sensitive data. Renders
 * nothing when the model is cleared — only an under-cleared verdict warns. The
 * operator may still proceed (warn + override); the override is audited at the
 * server action.
 */
export function ClearanceWarning({
  verdict,
  modelName,
  scope,
  className,
}: {
  verdict: ClearanceVerdict;
  /** Human label for the model being warned about. */
  modelName: string;
  /** Localized noun for the data container, e.g. "collection" / "this upload". */
  scope: string;
  className?: string;
}) {
  const t = useTranslations("Confidentiality");
  const label = useSensitivityLabel();
  const localityLabel = useLocalityLabel();
  if (verdict.ok) return null;
  return (
    <Alert variant="destructive" className={className}>
      <ShieldAlert className="size-4" />
      <AlertTitle>{t("clearanceTitle")}</AlertTitle>
      <AlertDescription>
        {t("clearanceWarning", {
          model: modelName,
          locality: localityLabel(verdict.locality),
          clearance: label(verdict.clearance),
          sensitivity: label(verdict.sensitivity),
          scope,
        })}
      </AlertDescription>
    </Alert>
  );
}
