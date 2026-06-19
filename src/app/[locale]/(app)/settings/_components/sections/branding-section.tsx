"use client";

import { useRef, useState } from "react";
import { Check, ImageIcon } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardSectionHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  removeInstanceLogoAction,
  updateInstanceSettingsAction,
  uploadInstanceLogoAction,
} from "@/app/actions/instance-settings";
import {
  ACCENT_COLORS,
  type AccentColor,
  type InstanceSettingsEditor,
} from "@/lib/instance-settings/types";
import { LOGO_MAX_BYTES, LOGO_MIME_TYPES } from "@/lib/schemas/instance-settings";
import { SectionFooter } from "../section-footer";

// A fixed palette of selectable brand accents (data, not theme chrome) — each
// renders a swatch the operator picks for resident-facing surfaces, so concrete
// colors are intentional here rather than design tokens.
const ACCENT_SWATCHES: Record<AccentColor, string> = {
  falu: "#7b332e",
  green: "#2f5d4f",
  blue: "#2f4a6b",
  purple: "#6c4a78",
  ochre: "#8a6a2e",
};

/** Up to two leading letters of the instance name, for the logo placeholder. */
function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
}

/**
 * Märke — resident-facing branding. The logo uploads immediately via its own
 * button (binary FormData); the accent color + chat display name + welcome
 * greeting save through the section footer. Re-submits the general fields
 * unchanged so saving here never clobbers the Allmänt section.
 */
export function BrandingSection({ settings }: { settings: InstanceSettingsEditor }) {
  const t = useTranslations("Settings");
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);

  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [logoVersion, setLogoVersion] = useState(0);
  const [accentColor, setAccentColor] = useState<AccentColor>(settings.accentColor);
  const [chatDisplayName, setChatDisplayName] = useState(settings.chatDisplayName);
  const [welcomeMessage, setWelcomeMessage] = useState(settings.welcomeMessage);
  const [baseline, setBaseline] = useState({
    accentColor: settings.accentColor,
    chatDisplayName: settings.chatDisplayName,
    welcomeMessage: settings.welcomeMessage,
  });

  const dirty =
    accentColor !== baseline.accentColor ||
    chatDisplayName !== baseline.chatDisplayName ||
    welcomeMessage !== baseline.welcomeMessage;

  function onReset() {
    setAccentColor(baseline.accentColor);
    setChatDisplayName(baseline.chatDisplayName);
    setWelcomeMessage(baseline.welcomeMessage);
  }

  async function onSave() {
    setSaving(true);
    try {
      await updateInstanceSettingsAction({
        instanceName: settings.instanceName,
        timezone: settings.timezone,
        defaultLocale: settings.defaultLocale,
        accentColor,
        chatDisplayName: chatDisplayName.trim(),
        welcomeMessage: welcomeMessage.trim(),
      });
      setBaseline({
        accentColor,
        chatDisplayName: chatDisplayName.trim(),
        welcomeMessage: welcomeMessage.trim(),
      });
      setChatDisplayName(chatDisplayName.trim());
      setWelcomeMessage(welcomeMessage.trim());
      toast.success(t("footer.saved"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("footer.failed"));
    } finally {
      setSaving(false);
    }
  }

  async function onPickLogo(file: File) {
    if (!(LOGO_MIME_TYPES as readonly string[]).includes(file.type)) {
      toast.error(t("branding.logoTypeError"));
      return;
    }
    if (file.size > LOGO_MAX_BYTES) {
      toast.error(t("branding.logoSizeError"));
      return;
    }
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append("logo", file);
      await uploadInstanceLogoAction(fd);
      setLogoVersion((v) => v + 1);
      toast.success(t("branding.logoUploaded"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("footer.failed"));
    } finally {
      setUploading(false);
    }
  }

  async function onRemoveLogo() {
    setUploading(true);
    try {
      await removeInstanceLogoAction();
      setLogoVersion((v) => v + 1);
      toast.success(t("branding.logoRemoved"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("footer.failed"));
    } finally {
      setUploading(false);
    }
  }

  const logoSrc = settings.logoUrl ? `${settings.logoUrl}?v=${logoVersion}` : null;

  return (
    <div className="grid gap-6">
      <div className="grid gap-1">
        <h2 className="font-heading text-[22px] font-bold tracking-[-0.01em]">
          {t("branding.title")}
        </h2>
        <p className="text-muted-foreground text-sm">{t("branding.subtitle")}</p>
      </div>

      <Card className="gap-0 overflow-hidden p-0">
        <CardSectionHeader icon={ImageIcon} label={t("branding.appearanceCard")} />
        <div className="grid gap-6 p-5">
          {/* Logo */}
          <div className="grid gap-2.5">
            <Label className="text-sm font-semibold">{t("branding.logo")}</Label>
            <div className="flex items-center gap-4">
              {logoSrc ? (
                // eslint-disable-next-line @next/next/no-img-element -- single dynamic brand asset, not a layout image
                <img
                  src={logoSrc}
                  alt=""
                  className="size-16 shrink-0 rounded-2xl border object-cover"
                />
              ) : (
                <div
                  aria-hidden
                  className="bg-foreground text-background font-heading grid size-16 shrink-0 place-items-center rounded-2xl text-xl font-bold"
                >
                  {initials(settings.instanceName)}
                </div>
              )}
              <div className="grid gap-1.5">
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={uploading}
                    onClick={() => fileRef.current?.click()}
                  >
                    {uploading ? t("branding.uploading") : t("branding.upload")}
                  </Button>
                  {settings.logoUrl ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={uploading}
                      onClick={onRemoveLogo}
                    >
                      {t("branding.removeLogo")}
                    </Button>
                  ) : null}
                </div>
                <p className="text-muted-foreground text-[12px]">{t("branding.logoHint")}</p>
              </div>
              <input
                ref={fileRef}
                type="file"
                accept={LOGO_MIME_TYPES.join(",")}
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void onPickLogo(file);
                  e.target.value = "";
                }}
              />
            </div>
          </div>

          {/* Accent color */}
          <div className="grid gap-2.5">
            <Label className="text-sm font-semibold">{t("branding.accent")}</Label>
            <div className="flex items-center gap-2.5">
              {ACCENT_COLORS.map((c) => {
                const isActive = c === accentColor;
                return (
                  <button
                    key={c}
                    type="button"
                    aria-label={t(`branding.accent${c[0]!.toUpperCase()}${c.slice(1)}`)}
                    aria-pressed={isActive}
                    onClick={() => setAccentColor(c)}
                    style={{ backgroundColor: ACCENT_SWATCHES[c] }}
                    className={cn(
                      "ring-offset-card size-9 rounded-lg ring-offset-2 transition-shadow",
                      isActive
                        ? "ring-foreground ring-2"
                        : "ring-border hover:ring-border-strong ring-1",
                    )}
                  >
                    {isActive ? <Check className="mx-auto size-4 text-white" /> : null}
                  </button>
                );
              })}
            </div>
            <p className="text-muted-foreground text-[12px]">{t("branding.accentHint")}</p>
          </div>

          {/* Chat display name */}
          <div className="grid gap-2">
            <Label htmlFor="chatDisplayName" className="text-sm font-semibold">
              {t("branding.displayName")}
            </Label>
            <Input
              id="chatDisplayName"
              value={chatDisplayName}
              placeholder={settings.displayNamePlaceholder}
              onChange={(e) => setChatDisplayName(e.target.value)}
              maxLength={120}
            />
          </div>

          {/* Welcome greeting */}
          <div className="grid gap-2">
            <Label htmlFor="welcomeMessage" className="text-sm font-semibold">
              {t("branding.welcome")}
            </Label>
            <Textarea
              id="welcomeMessage"
              value={welcomeMessage}
              placeholder={settings.welcomePlaceholder}
              onChange={(e) => setWelcomeMessage(e.target.value)}
              maxLength={500}
              rows={3}
            />
          </div>
        </div>
      </Card>

      <SectionFooter dirty={dirty} saving={saving} onSave={onSave} onReset={onReset} />
    </div>
  );
}
