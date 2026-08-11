"use client";

import { useState } from "react";
import { Check, Copy, Globe, Home, Radar } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Card, CardSectionHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  setQueryTrackingAction,
  updateInstanceSettingsAction,
} from "@/app/actions/instance-settings";
import type { AppLocale } from "@/i18n/routing";
import type { InstanceSettingsEditor } from "@/lib/instance-settings/types";
import { SectionFooter } from "../section-footer";

const TIMEZONES = [
  "Europe/Stockholm",
  "Europe/Oslo",
  "Europe/Copenhagen",
  "Europe/Helsinki",
  "Europe/Berlin",
  "Europe/London",
  "UTC",
];

/** "Europe/Stockholm (UTC+1)" — append the current short offset for readability. */
function tzLabel(tz: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      timeZoneName: "shortOffset",
    }).formatToParts(new Date());
    const off = parts.find((p) => p.type === "timeZoneName")?.value ?? "";
    return off ? `${tz} (${off})` : tz;
  } catch {
    return tz;
  }
}

function CopyButton({ value, ariaLabel }: { value: string; ariaLabel: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          /* clipboard unavailable */
        }
      }}
      className="border-border bg-card text-muted-foreground hover:border-border-strong hover:bg-surface-2 hover:text-foreground grid size-[30px] shrink-0 place-items-center rounded-md border transition-colors"
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
    </button>
  );
}

/**
 * Allmänt — the instance identity (name, timezone, default interface language)
 * plus the read-only data-residency status. Required fields bind to resolved
 * values; the form re-submits the (raw) branding text untouched so saving here
 * never clobbers the Märke section.
 */
export function GeneralSection({
  settings,
  address,
}: {
  settings: InstanceSettingsEditor;
  address: string;
}) {
  const t = useTranslations("Settings");
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [instanceName, setInstanceName] = useState(settings.instanceName);
  const [timezone, setTimezone] = useState(settings.timezone);
  const [locale, setLocale] = useState<AppLocale>(settings.defaultLocale);
  const [groundingContext, setGroundingContext] = useState(settings.groundingExtraContext);
  const [baseline, setBaseline] = useState({
    instanceName: settings.instanceName,
    timezone: settings.timezone,
    locale: settings.defaultLocale,
    groundingContext: settings.groundingExtraContext,
  });

  const [tracking, setTracking] = useState(settings.queryTrackingEnabled);
  const [trackingBusy, setTrackingBusy] = useState(false);

  const dirty =
    instanceName !== baseline.instanceName ||
    timezone !== baseline.timezone ||
    locale !== baseline.locale ||
    groundingContext !== baseline.groundingContext;

  // The tracking opt-in saves immediately (its own audited command) — it is a
  // privacy switch, not part of the form's save-the-whole-resource flow.
  async function onToggleTracking(next: boolean) {
    setTrackingBusy(true);
    setTracking(next);
    try {
      await setQueryTrackingAction({ enabled: next });
      toast.success(next ? t("general.trackingOn") : t("general.trackingOff"));
      router.refresh();
    } catch (err) {
      setTracking(!next);
      toast.error(err instanceof Error ? err.message : t("footer.failed"));
    } finally {
      setTrackingBusy(false);
    }
  }

  function onReset() {
    setInstanceName(baseline.instanceName);
    setTimezone(baseline.timezone);
    setLocale(baseline.locale);
    setGroundingContext(baseline.groundingContext);
  }

  async function onSave() {
    setSaving(true);
    try {
      await updateInstanceSettingsAction({
        instanceName: instanceName.trim(),
        timezone,
        defaultLocale: locale,
        groundingExtraContext: groundingContext.trim(),
        // Re-submit the branding fields unchanged (raw — empty stays null).
        accentColor: settings.accentColor,
        chatDisplayName: settings.chatDisplayName,
        welcomeMessage: settings.welcomeMessage,
      });
      setBaseline({
        instanceName: instanceName.trim(),
        timezone,
        locale,
        groundingContext: groundingContext.trim(),
      });
      setInstanceName(instanceName.trim());
      setGroundingContext(groundingContext.trim());
      toast.success(t("footer.saved"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("footer.failed"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid gap-6">
      <div className="grid gap-1">
        <h2 className="font-heading text-[22px] font-bold tracking-[-0.01em]">
          {t("general.title")}
        </h2>
        <p className="text-muted-foreground text-sm">{t("general.subtitle")}</p>
      </div>

      <Card className="gap-0 overflow-hidden p-0">
        <CardSectionHeader icon={Home} label={t("general.instanceCard")} />
        <div className="grid gap-5 p-5">
          <div className="grid gap-2">
            <Label htmlFor="instanceName" className="text-sm font-semibold">
              {t("general.instanceName")}
            </Label>
            <Input
              id="instanceName"
              value={instanceName}
              onChange={(e) => setInstanceName(e.target.value)}
              maxLength={120}
            />
            <p className="text-muted-foreground text-[12px]">{t("general.instanceNameHint")}</p>
          </div>

          <div className="grid gap-2">
            <Label className="text-sm font-semibold">{t("general.address")}</Label>
            <div className="bg-muted/40 flex items-center gap-2.5 rounded-lg border py-2.5 pr-2.5 pl-3.5">
              <span
                className="text-muted-foreground flex-1 truncate font-mono text-[13px]"
                title={address}
              >
                {address}
              </span>
              <CopyButton value={address} ariaLabel={t("general.copyAddress")} />
            </div>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="groundingContext" className="text-sm font-semibold">
              {t("general.groundingContext")}
            </Label>
            <Textarea
              id="groundingContext"
              value={groundingContext}
              onChange={(e) => setGroundingContext(e.target.value)}
              maxLength={4000}
              rows={3}
            />
            <p className="text-muted-foreground text-[12px]">{t("general.groundingContextHint")}</p>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="grid gap-2">
              <Label className="text-sm font-semibold">{t("general.timezone")}</Label>
              <Select value={timezone} onValueChange={(v) => v && setTimezone(v)}>
                <SelectTrigger className="w-full">
                  <SelectValue>{(v: string) => tzLabel(v)}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {TIMEZONES.map((z) => (
                    <SelectItem key={z} value={z}>
                      {tzLabel(z)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label className="text-sm font-semibold">{t("general.language")}</Label>
              <Select value={locale} onValueChange={(v) => v && setLocale(v as AppLocale)}>
                <SelectTrigger className="w-full">
                  <SelectValue>
                    {(v: string) =>
                      v === "sv" ? t("general.languageSv") : t("general.languageEn")
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="sv">{t("general.languageSv")}</SelectItem>
                  <SelectItem value="en">{t("general.languageEn")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>
      </Card>

      <Card className="gap-0 overflow-hidden p-0">
        <CardSectionHeader icon={Globe} label={t("general.dataResidencyCard")} />
        <div className="px-5">
          <div className="flex items-center justify-between py-4">
            <span className="text-sm">{t("general.region")}</span>
            <Badge variant="soft" className="uppercase">
              {t("general.regionValue")}
            </Badge>
          </div>
          <Separator />
          <div className="flex items-center justify-between py-4">
            <span className="text-sm">{t("general.modelStaysInEu")}</span>
            <span className="text-success flex items-center gap-1.5 text-sm font-medium">
              <Check className="size-4" strokeWidth={2} />
              {t("general.active")}
            </span>
          </div>
        </div>
      </Card>

      <Card className="gap-0 overflow-hidden p-0">
        <CardSectionHeader icon={Radar} label={t("general.trackingCard")} />
        <div className="flex items-center justify-between gap-6 p-5">
          <div className="grid gap-1">
            <Label htmlFor="queryTracking" className="text-sm font-semibold">
              {t("general.trackingLabel")}
            </Label>
            <p className="text-muted-foreground text-[12px]">{t("general.trackingHint")}</p>
          </div>
          <Switch
            id="queryTracking"
            checked={tracking}
            disabled={trackingBusy}
            onCheckedChange={onToggleTracking}
          />
        </div>
      </Card>

      <SectionFooter dirty={dirty} saving={saving} onSave={onSave} onReset={onReset} />
    </div>
  );
}
