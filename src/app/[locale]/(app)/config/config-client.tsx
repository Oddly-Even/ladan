"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
// format.ts only type-imports the engine, so it is safe in a client bundle
// (unlike the engine index, which pulls server-only db code).
import { renderPlan } from "@/lib/config-engine/format";
import { applyConfigAction, exportConfigAction, planConfigAction } from "@/app/actions/config";
import type { NewSecret } from "@/lib/config-engine/resource-adapter";

export function ConfigClient() {
  const t = useTranslations("Config");
  const [specText, setSpecText] = useState("");
  const [prune, setPrune] = useState(false);
  const [output, setOutput] = useState("");
  const [secrets, setSecrets] = useState<NewSecret[]>([]);
  const [pending, startTransition] = useTransition();

  function parseSpec(): unknown | undefined {
    try {
      return JSON.parse(specText);
    } catch {
      toast.error(t("invalidJson"));
      return undefined;
    }
  }

  function onPlan() {
    const spec = parseSpec();
    if (spec === undefined) return;
    startTransition(async () => {
      const res = await planConfigAction(spec);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setSecrets([]);
      setOutput(renderPlan(res.plan));
    });
  }

  function onApply() {
    const spec = parseSpec();
    if (spec === undefined) return;
    startTransition(async () => {
      const res = await applyConfigAction(spec, prune);
      if (!res.ok) {
        toast.error(res.needsPrune ? t("needsPrune") : res.error);
        return;
      }
      setOutput(renderPlan(res.result.plan));
      setSecrets(res.result.newSecrets);
      toast.success(t("applied"));
    });
  }

  function onExport() {
    startTransition(async () => {
      const res = await exportConfigAction();
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setSpecText(res.json);
      toast.success(t("exported"));
    });
  }

  return (
    <div className="grid gap-4">
      <Textarea
        value={specText}
        onChange={(e) => setSpecText(e.target.value)}
        placeholder={t("specPlaceholder")}
        spellCheck={false}
        className="min-h-72 font-mono text-[12px]"
      />

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={onPlan} disabled={pending || specText.trim().length === 0}>
          {t("actions.plan")}
        </Button>
        <Button
          variant="default"
          onClick={onApply}
          disabled={pending || specText.trim().length === 0}
        >
          {t("actions.apply")}
        </Button>
        <Button variant="outline" onClick={onExport} disabled={pending}>
          {t("actions.export")}
        </Button>
        <Label className="text-muted-foreground ml-2 flex items-center gap-2 text-[13px]">
          <Checkbox checked={prune} onCheckedChange={(v) => setPrune(v === true)} />
          {t("prune")}
        </Label>
      </div>

      {secrets.length > 0 ? (
        <div className="border-border rounded-md border p-3">
          <div className="text-foreground mb-2 text-[13px] font-medium">{t("newSecrets")}</div>
          <ul className="grid gap-1 font-mono text-[12px]">
            {secrets.map((s) => (
              <li key={`${s.resource}:${s.key}`}>
                <span className="text-muted-foreground">
                  {s.resource} &ldquo;{s.key}&rdquo;:
                </span>{" "}
                {s.secret}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {output ? (
        <pre className="border-border bg-muted/30 overflow-auto rounded-md border p-3 font-mono text-[12px] whitespace-pre-wrap">
          {output}
        </pre>
      ) : null}
    </div>
  );
}
