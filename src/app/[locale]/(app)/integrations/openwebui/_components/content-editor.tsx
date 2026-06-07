"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { parsePatternLines } from "@/lib/crawl-config-form";
import { updateOpenWebUiContentAction } from "@/app/actions/openwebui";
import type {
  BannerType,
  EffectiveOpenWebUiContent,
  OpenWebUiContentOverrides,
} from "@/lib/openwebui/content";

const BANNER_TYPES: BannerType[] = ["info", "warning", "error", "success"];

/**
 * Editor for the deployment-wide OpenWebUI-specific curated content (assistant
 * identity, starter chips, banner). Each section has a "Customize" toggle: when
 * off, the coded default is shown read-only and submitted as `null` (reset-to-
 * default); when on, the operator's value is submitted.
 *
 * Note: curated PROMPT RECIPES are NOT edited here — they are a vendor-neutral
 * feature shared with Eneo (MCP prompts), edited on the `/prompts` page.
 */
export function ContentEditor({
  effective,
  overrides,
}: {
  effective: EffectiveOpenWebUiContent;
  overrides: OpenWebUiContentOverrides;
}) {
  const t = useTranslations("OpenWebUI.content");
  const router = useRouter();
  const [saving, setSaving] = useState(false);

  // Per-section "customized" state seeded from whether an override exists; the
  // value is seeded from the override (if any) else the effective default.
  const [nameOn, setNameOn] = useState(overrides.assistantName != null);
  const [name, setName] = useState(effective.assistantName);

  const [sysOn, setSysOn] = useState(overrides.assistantSystemPrompt != null);
  const [sys, setSys] = useState(effective.assistantSystemPrompt);

  const [chipsOn, setChipsOn] = useState(overrides.suggestionPrompts != null);
  const [chips, setChips] = useState(effective.suggestionPrompts.join("\n"));

  const [bannerOn, setBannerOn] = useState(
    overrides.bannerContent != null || overrides.bannerType != null,
  );
  const [bannerContent, setBannerContent] = useState(effective.bannerContent);
  const [bannerType, setBannerType] = useState<BannerType>(effective.bannerType);

  async function onSave() {
    setSaving(true);
    try {
      await updateOpenWebUiContentAction({
        assistantName: nameOn ? name.trim() : null,
        assistantSystemPrompt: sysOn ? sys.trim() : null,
        suggestionPrompts: chipsOn ? parsePatternLines(chips) : null,
        bannerContent: bannerOn ? bannerContent.trim() : null,
        bannerType: bannerOn ? bannerType : null,
      });
      toast.success(t("toastSaved"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastFailed"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid gap-5">
      {/* Assistant */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("assistantSection")}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4">
          <SectionToggle t={t} on={nameOn} onChange={setNameOn} label={t("assistantNameLabel")} />
          <Input value={name} onChange={(e) => setName(e.target.value)} disabled={!nameOn} />
          <SectionToggle
            t={t}
            on={sysOn}
            onChange={setSysOn}
            label={t("assistantSystemPromptLabel")}
          />
          <Textarea
            value={sys}
            onChange={(e) => setSys(e.target.value)}
            disabled={!sysOn}
            rows={8}
          />
        </CardContent>
      </Card>

      {/* Starter chips */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("chipsSection")}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2">
          <SectionToggle t={t} on={chipsOn} onChange={setChipsOn} label={t("chipsLabel")} />
          <p className="text-muted-foreground text-xs">{t("chipsHelp")}</p>
          <Textarea
            value={chips}
            onChange={(e) => setChips(e.target.value)}
            disabled={!chipsOn}
            rows={5}
          />
        </CardContent>
      </Card>

      {/* Banner */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("bannerSection")}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3">
          <SectionToggle t={t} on={bannerOn} onChange={setBannerOn} label={t("bannerLabel")} />
          <div className="grid gap-1.5">
            <Label htmlFor="banner-type">{t("bannerTypeLabel")}</Label>
            <Select
              value={bannerType}
              onValueChange={(v) => v && setBannerType(v as BannerType)}
              disabled={!bannerOn}
            >
              <SelectTrigger id="banner-type" className="w-full min-w-0">
                <SelectValue>{(v: unknown) => t(`bannerType_${String(v)}`)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {BANNER_TYPES.map((bt) => (
                  <SelectItem key={bt} value={bt}>
                    {t(`bannerType_${bt}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Textarea
            value={bannerContent}
            onChange={(e) => setBannerContent(e.target.value)}
            disabled={!bannerOn}
            rows={2}
          />
        </CardContent>
      </Card>

      <div className="flex justify-end">
        <Button onClick={onSave} disabled={saving}>
          {saving ? t("saving") : t("saveButton")}
        </Button>
      </div>
    </div>
  );
}

/** A per-section "Customize" toggle (off ⇒ the coded default is used + read-only). */
function SectionToggle({
  t,
  on,
  onChange,
  label,
}: {
  t: (key: string) => string;
  on: boolean;
  onChange: (on: boolean) => void;
  label: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <Label className="font-medium">{label}</Label>
      <label className="text-muted-foreground flex cursor-pointer items-center gap-2 text-xs">
        <Checkbox checked={on} onCheckedChange={(c) => onChange(c === true)} />
        {on ? t("customized") : t("usingDefault")}
      </label>
    </div>
  );
}
