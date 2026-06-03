"use client";

import { AlertTriangle } from "lucide-react";
import { useTranslations } from "next-intl";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import type { McpTemplateParameter } from "@/lib/mcp/templates";

/**
 * Boolean parameter keys whose enabled state surfaces a security warning. The
 * value is the i18n key under `McpServers.paramFields.warnings`. Single source
 * of truth — both the create picker and the edit panel render through this
 * field, so the table no longer needs mirroring across files.
 */
const BOOLEAN_PARAM_WARNINGS: Record<string, string> = {
  skip_session_check: "skipSessionCheck",
};

export function BooleanField({
  paramKey,
  decl,
  value,
  onChange,
  disabled = false,
  disabledHint,
}: {
  paramKey: string;
  decl: Extract<McpTemplateParameter, { type: "boolean" }>;
  value: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  disabledHint?: string;
}) {
  const tWarn = useTranslations("McpServers.paramFields.warnings");
  const tFields = useTranslations("McpServers.paramFields");
  const warningKey = BOOLEAN_PARAM_WARNINGS[paramKey];
  // A locked toggle is fixed at its defaultValue (always on for the template that
  // declares it) — rendered checked + disabled with a muted "always on" hint, so
  // it presents uniformly next to switchable toggles.
  const locked = decl.locked === true;
  const effectiveChecked = locked ? decl.defaultValue !== false : value;
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex min-w-0 items-start gap-2">
        <Checkbox
          id={paramKey}
          checked={effectiveChecked}
          disabled={disabled || locked}
          onCheckedChange={(next) => onChange(next === true)}
          className="mt-0.5"
        />
        <div className="grid min-w-0 gap-0.5">
          <Label htmlFor={paramKey} className="cursor-pointer">
            {decl.label}
          </Label>
          {decl.description ? (
            <p className="text-muted-foreground text-[11px] [overflow-wrap:anywhere]">
              {decl.description}
            </p>
          ) : null}
          {locked ? (
            <p className="text-muted-foreground text-[11px] [overflow-wrap:anywhere]">
              {tFields("alwaysOn")}
            </p>
          ) : disabled && disabledHint ? (
            <p className="text-destructive text-[11px] [overflow-wrap:anywhere]">{disabledHint}</p>
          ) : null}
        </div>
      </div>
      {warningKey && value ? (
        <Alert variant="destructive" className="mt-1 min-w-0">
          <AlertTriangle />
          <AlertDescription className="[overflow-wrap:anywhere]">
            {tWarn(warningKey)}
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}
