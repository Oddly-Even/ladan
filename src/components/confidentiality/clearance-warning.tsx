"use client";

import { useTranslations } from "next-intl";
import { ShieldAlert } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useSensitivityLabel } from "@/components/confidentiality/sensitivity-badge";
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
  if (verdict.ok) return null;
  return (
    <Alert variant="destructive" className={className}>
      <ShieldAlert className="size-4" />
      <AlertDescription>
        {t("clearanceWarning", {
          model: modelName,
          clearance: label(verdict.clearance),
          sensitivity: label(verdict.sensitivity),
          scope,
        })}
      </AlertDescription>
    </Alert>
  );
}
