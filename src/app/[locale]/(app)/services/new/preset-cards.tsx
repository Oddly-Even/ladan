"use client";

/**
 * The shortcut above the blank service form: presets for services that have
 * nothing to configure.
 *
 * Picking one creates the draft with its capabilities and its Inputs answer
 * already set, then opens the builder on Destination — the one genuine choice
 * left. The operator names the service here because the name is what a preset
 * cannot supply: it is the accountability label the audit trail, the cost
 * rollup, and the destination all carry.
 *
 * A preset whose deployment models are missing is disabled with the reason
 * inline, so the operator learns it here rather than at the publish gate. That
 * notice sits OUTSIDE the disclosure button — it carries a link, and an anchor
 * inside a button is neither valid HTML nor reachable by keyboard.
 */
import { useState, useTransition } from "react";
import { AudioLines, FileSpreadsheet, Globe2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Link, useRouter } from "@/i18n/navigation";
import { createServiceDraftAction } from "@/app/actions/services";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ServicePresetId } from "@/lib/services/preset-ids";

const ICONS: Record<ServicePresetId, typeof FileSpreadsheet> = {
  fileAnalysis: FileSpreadsheet,
  audioTranscription: AudioLines,
  openData: Globe2,
};

export type PresetCard = {
  id: ServicePresetId;
  /** Deployment models this preset needs that are NOT registered. Empty ⇒ ready. */
  missingPrerequisites: string[];
};

export function PresetCards({
  presets,
  ownerUserId,
}: {
  presets: PresetCard[];
  ownerUserId: string;
}) {
  const t = useTranslations("Services.builder.presets");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState<ServicePresetId | null>(null);
  const [name, setName] = useState("");

  function create(preset: ServicePresetId) {
    const trimmed = name.trim();
    if (!trimmed || pending) return;
    startTransition(async () => {
      try {
        const detail = await createServiceDraftAction({ name: trimmed, preset, ownerUserId });
        router.push(`/services/${detail.slug}/setup`);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
      }
    });
  }

  return (
    <Card className="grid gap-3 px-5 py-5">
      <div className="grid gap-1">
        <h2 className="text-[15px] font-semibold">{t("title")}</h2>
        <p className="text-muted-foreground text-[12px] leading-relaxed">{t("lede")}</p>
      </div>

      <ul className="grid gap-2">
        {presets.map((preset) => {
          const Icon = ICONS[preset.id];
          const blocked = preset.missingPrerequisites.length > 0;
          const expanded = open === preset.id;
          const panelId = `preset-panel-${preset.id}`;
          return (
            <li key={preset.id} className="border-border-subtle rounded-md border">
              <button
                type="button"
                disabled={blocked}
                aria-expanded={expanded}
                aria-controls={panelId}
                onClick={() => {
                  setOpen(expanded ? null : preset.id);
                  setName("");
                }}
                className="hover:bg-surface-1/60 grid w-full gap-1 rounded-md px-3.5 py-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent"
              >
                <span className="flex items-center gap-2 text-[13px] font-medium">
                  <Icon className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
                  {t(`card.${preset.id}.title`)}
                </span>
                <span className="text-muted-foreground text-[11.5px] leading-relaxed">
                  {t(`card.${preset.id}.body`)}
                </span>
              </button>

              {blocked ? (
                <p className="text-warning border-border-subtle border-t px-3.5 py-2.5 text-[11.5px] leading-relaxed">
                  {t("missingModels", {
                    models: preset.missingPrerequisites
                      .map((kind) => t(`model.${kind}`))
                      .join(", "),
                  })}{" "}
                  <Link href="/providers" className="font-semibold underline underline-offset-4">
                    {t("missingModelsCta")}
                  </Link>
                </p>
              ) : null}

              {expanded && !blocked ? (
                <div id={panelId} className="border-border-subtle grid gap-2 border-t px-3.5 py-3">
                  <div className="grid gap-1.5">
                    <Label htmlFor={`preset-name-${preset.id}`}>{t("nameLabel")}</Label>
                    <Input
                      id={`preset-name-${preset.id}`}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={t(`card.${preset.id}.namePlaceholder`)}
                      maxLength={200}
                      aria-required
                    />
                    <p className="text-muted-foreground text-[11.5px] leading-relaxed">
                      {t("nameHint")}
                    </p>
                  </div>
                  <div className="flex justify-end">
                    <Button
                      onClick={() => create(preset.id)}
                      disabled={name.trim().length === 0 || pending}
                    >
                      {pending ? t("creating") : t("createCta")}
                    </Button>
                  </div>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
