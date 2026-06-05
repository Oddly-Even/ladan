"use client";

import { useEffect, useState, useTransition } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
// format.ts only type-imports the engine, so it is safe in a client bundle
// (unlike the engine index, which pulls server-only db code).
import { renderPlan } from "@/lib/config-engine/format";
import type { ConfigValidation } from "@/lib/config-engine/validate";
import type { ConfigVersionRow } from "@/lib/config-engine/versions/store";
import type { NewSecret } from "@/lib/config-engine/resource-adapter";
import {
  createDraftAction,
  discardDraftAction,
  listConfigVersionsAction,
  promoteDraftAction,
  updateDraftAction,
  validateDraftAction,
} from "@/app/actions/config";

const statusClass: Record<string, string> = {
  active: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
  draft: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  superseded: "bg-muted text-muted-foreground",
};

export function ConfigClient() {
  const t = useTranslations("Config");
  const format = useFormatter();
  const [versions, setVersions] = useState<ConfigVersionRow[]>([]);
  const [selected, setSelected] = useState<ConfigVersionRow | null>(null);
  const [specText, setSpecText] = useState("");
  const [validation, setValidation] = useState<ConfigValidation | null>(null);
  const [prune, setPrune] = useState(false);
  const [secrets, setSecrets] = useState<NewSecret[]>([]);
  const [pending, startTransition] = useTransition();

  const isDraft = selected?.status === "draft";

  function refresh(keepId?: string) {
    return listConfigVersionsAction().then((res) => {
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setVersions(res.versions);
      const keep = keepId ?? selected?.id;
      const next = keep ? (res.versions.find((v) => v.id === keep) ?? null) : null;
      if (next) setSelected(next);
    });
  }

  useEffect(() => {
    startTransition(async () => {
      await refresh();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function select(version: ConfigVersionRow) {
    setSelected(version);
    setSpecText(JSON.stringify(version.spec, null, 2));
    setValidation(null);
    setSecrets([]);
  }

  function parseSpec(): unknown | undefined {
    try {
      return JSON.parse(specText);
    } catch {
      toast.error(t("invalidJson"));
      return undefined;
    }
  }

  function onNewDraft() {
    startTransition(async () => {
      const res = await createDraftAction({ forkFromActive: true });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      await refresh(res.version.id);
      select(res.version);
      toast.success(t("toast.draftCreated"));
    });
  }

  function onForkToDraft(from: ConfigVersionRow) {
    startTransition(async () => {
      const created = await createDraftAction({ label: from.label });
      if (!created.ok) {
        toast.error(created.error);
        return;
      }
      const saved = await updateDraftAction(created.version.id, from.spec);
      if (!saved.ok) {
        toast.error(saved.error);
        return;
      }
      await refresh(created.version.id);
      select(saved.result.version);
      setValidation(saved.result.validation);
      toast.success(t("toast.forked"));
    });
  }

  function onSave() {
    if (!selected) return;
    const spec = parseSpec();
    if (spec === undefined) return;
    startTransition(async () => {
      const res = await updateDraftAction(selected.id, spec);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setValidation(res.result.validation);
      setSecrets([]);
      await refresh(selected.id);
      toast.success(t("toast.saved"));
    });
  }

  function onValidate() {
    if (!selected) return;
    startTransition(async () => {
      const res = await validateDraftAction(selected.id);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setValidation(res.validation);
    });
  }

  function onPromote() {
    if (!selected) return;
    startTransition(async () => {
      const res = await promoteDraftAction(selected.id, prune);
      if (!res.ok) {
        toast.error(res.needsPrune ? t("needsPrune") : res.error);
        return;
      }
      setValidation({ ok: true, issues: [], plan: res.result.result.plan });
      setSecrets(res.result.result.newSecrets);
      await refresh(selected.id);
      toast.success(t("toast.promoted"));
    });
  }

  function onDiscard() {
    if (!selected) return;
    startTransition(async () => {
      const res = await discardDraftAction(selected.id);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setSelected(null);
      setSpecText("");
      setValidation(null);
      await refresh();
      toast.success(t("toast.discarded"));
    });
  }

  return (
    <div className="grid gap-4 md:grid-cols-[16rem_1fr]">
      <div className="grid content-start gap-2">
        <Button onClick={onNewDraft} disabled={pending}>
          {t("versions.newDraft")}
        </Button>
        {versions.length === 0 ? (
          <p className="text-muted-foreground text-[13px]">{t("versions.empty")}</p>
        ) : (
          <ul className="grid gap-1">
            {versions.map((v) => (
              <li key={v.id}>
                <button
                  type="button"
                  onClick={() => select(v)}
                  className={cn(
                    "border-border hover:bg-muted/50 w-full rounded-md border px-3 py-2 text-left",
                    selected?.id === v.id && "ring-ring ring-2",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[12px]">#{v.seq}</span>
                    <span
                      className={cn(
                        "rounded px-1.5 py-0.5 text-[11px] font-medium",
                        statusClass[v.status],
                      )}
                    >
                      {t(`status.${v.status}`)}
                    </span>
                  </div>
                  <div className="truncate text-[13px]">{v.label || "—"}</div>
                  <div className="text-muted-foreground text-[11px]">
                    {t("versions.created", { date: format.dateTime(new Date(v.createdAt)) })}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="grid content-start gap-3">
        {selected ? (
          <div className="text-foreground text-[13px] font-medium">
            {isDraft
              ? t("editor.draftTitle", { seq: selected.seq })
              : t("editor.readonlyTitle", { seq: selected.seq })}
          </div>
        ) : (
          <p className="text-muted-foreground text-[13px]">{t("editor.selectPrompt")}</p>
        )}

        <Textarea
          value={specText}
          onChange={(e) => setSpecText(e.target.value)}
          placeholder={t("editor.placeholder")}
          spellCheck={false}
          readOnly={!isDraft}
          className="min-h-72 font-mono text-[12px]"
        />

        <div className="flex flex-wrap items-center gap-3">
          {isDraft ? (
            <>
              <Button onClick={onSave} disabled={pending}>
                {t("editor.save")}
              </Button>
              <Button variant="outline" onClick={onValidate} disabled={pending}>
                {t("editor.validate")}
              </Button>
              <Button onClick={onPromote} disabled={pending}>
                {t("editor.promote")}
              </Button>
              <Button variant="ghost" onClick={onDiscard} disabled={pending}>
                {t("editor.discard")}
              </Button>
              <Label className="text-muted-foreground ml-auto flex items-center gap-2 text-[13px]">
                <Checkbox checked={prune} onCheckedChange={(v) => setPrune(v === true)} />
                {t("prune")}
              </Label>
            </>
          ) : selected ? (
            <Button variant="outline" onClick={() => onForkToDraft(selected)} disabled={pending}>
              {t("versions.fork")}
            </Button>
          ) : null}
        </div>

        {validation ? (
          <div
            className={cn(
              "rounded-md border px-3 py-2 text-[13px]",
              validation.ok
                ? "border-emerald-500/30 text-emerald-700 dark:text-emerald-400"
                : "border-destructive/40 text-destructive",
            )}
          >
            {validation.ok
              ? t("planOk")
              : t("planErrors", {
                  count: validation.issues.filter((i) => i.severity === "error").length,
                })}
            {validation.issues.length > 0 ? (
              <ul className="mt-1 grid gap-0.5 font-mono text-[12px]">
                {validation.issues.map((i) => (
                  <li
                    key={`${i.severity}:${i.path}:${i.message}`}
                    className={i.severity === "warning" ? "text-amber-700 dark:text-amber-400" : ""}
                  >
                    {i.severity === "error" ? "!" : "~"} {i.path ? `${i.path}: ` : ""}
                    {i.message}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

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

        {validation?.plan ? (
          <pre className="border-border bg-muted/30 overflow-auto rounded-md border p-3 font-mono text-[12px] whitespace-pre-wrap">
            {renderPlan(validation.plan)}
          </pre>
        ) : null}
      </div>
    </div>
  );
}
