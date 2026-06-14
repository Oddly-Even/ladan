"use client";

import { useTranslations } from "next-intl";
import { Info, Plus, Trash2, TriangleAlert } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupCard } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { HEADER_PROFILES, type HeaderProfile } from "@/lib/auth/identity/header-profiles";

export type AccessBindingRow = {
  claimType: "role" | "group";
  claimValue: string;
  tagKey: string;
};

/**
 * Form state for a grant's end-user (subject) plane. List fields are kept as raw
 * newline/comma text in the UI and converted to `string[] | null` on save (see
 * {@link splitList} / {@link joinList}). `minAssurance` deliberately offers only
 * `none`/`asserted`: an api-key grant asserts identity via headers and can never
 * present a verified JWT, so the command layer rejects `verified`.
 */
export type AccessFormState = {
  trustForwardedUser: boolean;
  forwardedHeaderProfile: HeaderProfile | null;
  requireUser: boolean;
  minAssurance: "none" | "asserted";
  userAllowEmails: string;
  userAllowDomains: string;
  userDenyEmails: string;
  allowedTenants: string;
  ipAllowCidrs: string;
  unmappedUserAccess: "none" | "ceiling";
  bindings: AccessBindingRow[];
};

/** Split a textarea (newlines or commas) into a trimmed, deduped list, or null if empty. */
export function splitList(raw: string): string[] | null {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(/[\n,]+/)) {
    const v = part.trim();
    if (v.length === 0 || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out.length > 0 ? out : null;
}

/** Inverse of {@link splitList} for seeding the form from persisted values. */
export function joinList(values: string[] | null | undefined): string {
  return (values ?? []).join("\n");
}

export function EndUserAccessCard({
  value,
  onChange,
  collectionTagOptions,
  disabled,
}: {
  value: AccessFormState;
  onChange: (next: AccessFormState) => void;
  collectionTagOptions: { key: string; label: string }[];
  disabled?: boolean;
}) {
  const t = useTranslations("ApiKeys.access");
  const set = <K extends keyof AccessFormState>(key: K, v: AccessFormState[K]) =>
    onChange({ ...value, [key]: v });

  const updateBinding = (i: number, patch: Partial<AccessBindingRow>) =>
    set(
      "bindings",
      value.bindings.map((b, idx) => (idx === i ? { ...b, ...patch } : b)),
    );
  const addBinding = () =>
    set("bindings", [
      ...value.bindings,
      { claimType: "role", claimValue: "", tagKey: collectionTagOptions[0]?.key ?? "" },
    ]);
  const removeBinding = (i: number) =>
    set(
      "bindings",
      value.bindings.filter((_, idx) => idx !== i),
    );

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("subtitle")}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5">
        {/* Framing: by default a grant is one shared scope; everything here is
            the optional per-person layer, meaningful only with an identity. */}
        <p className="text-muted-foreground text-xs leading-relaxed">{t("lead")}</p>

        {/* --- Identity source + network binding (always visible) --- */}
        <div className="grid gap-4">
          <div className="grid gap-2">
            <label className="flex items-start gap-2 text-sm">
              <Switch
                checked={value.trustForwardedUser}
                onCheckedChange={(c) =>
                  onChange({
                    ...value,
                    trustForwardedUser: c,
                    // Clear the profile when trust is turned off (mirrors the
                    // DB check constraint + command refinement).
                    forwardedHeaderProfile: c ? value.forwardedHeaderProfile : null,
                  })
                }
                disabled={disabled}
                className="mt-0.5"
              />
              <span className="grid gap-0.5">
                <span className="font-medium">{t("trustLabel")}</span>
                <span className="text-muted-foreground text-[11px]">{t("trustHelp")}</span>
              </span>
            </label>

            {value.trustForwardedUser ? (
              <div className="grid gap-1.5 pl-9">
                <Label className="text-[11px]">{t("profileLabel")}</Label>
                <Select
                  value={value.forwardedHeaderProfile ?? "openwebui"}
                  onValueChange={(v) => v && set("forwardedHeaderProfile", v as HeaderProfile)}
                  disabled={disabled}
                >
                  <SelectTrigger className="w-full max-w-xs">
                    <SelectValue>{(v) => t(`profile.${String(v)}`)}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {HEADER_PROFILES.map((p) => (
                      <SelectItem key={p} value={p}>
                        {t(`profile.${p}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-muted-foreground text-[11px]">{t("profileHelp")}</p>
                {value.forwardedHeaderProfile === "eneo" ? (
                  <p className="text-warning text-[11px] leading-snug">
                    {t("profileEneoExperimentalHint")}
                  </p>
                ) : null}
                {value.ipAllowCidrs.trim().length === 0 ? (
                  // Forwarded identity without a network anchor: anyone holding
                  // the bearer can assert any end-user. Nudge toward the source-IP
                  // allowlist (the field below), which is the real mitigation for
                  // the asserted tier.
                  <Alert>
                    <TriangleAlert />
                    <AlertTitle>{t("trustWarningTitle")}</AlertTitle>
                    <AlertDescription>{t("trustWarningBody")}</AlertDescription>
                  </Alert>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* Network binding: a grant-level control useful even for pure machine
              grants, so it stays editable regardless of forwarded identity. */}
          <div className="grid gap-1.5">
            <Label className="text-[12px]">{t("networkLabel")}</Label>
            <ListField
              label={t("ipAllowLabel")}
              hint={t("ipAllowHelp")}
              value={value.ipAllowCidrs}
              onChange={(v) => set("ipAllowCidrs", v)}
              placeholder="10.0.0.0/8"
              disabled={disabled}
            />
          </div>
        </div>

        {/* Per-person sections are inert without a resolved end-user identity, so
            gate them behind forwarded-identity trust. Off => the grant's Scope
            (above the card) is the whole story. */}
        {value.trustForwardedUser ? (
          <>
            {/* --- Who may call (admission) --- */}
            <div className="grid gap-3">
              <Label>{t("sectionAdmissionLabel")}</Label>
              <label className="flex items-start gap-2 text-sm">
                <Switch
                  checked={value.requireUser}
                  onCheckedChange={(c) => set("requireUser", c)}
                  disabled={disabled}
                  className="mt-0.5"
                />
                <span className="grid gap-0.5">
                  <span className="font-medium">{t("requireUserLabel")}</span>
                  <span className="text-muted-foreground text-[11px]">{t("requireUserHelp")}</span>
                </span>
              </label>

              <div className="grid gap-2">
                <Label>{t("assuranceLabel")}</Label>
                <RadioGroup
                  value={value.minAssurance}
                  onValueChange={(v) => set("minAssurance", v as "none" | "asserted")}
                >
                  <RadioGroupCard
                    value="none"
                    title={t("assuranceNone")}
                    description={t("assuranceNoneHelp")}
                  />
                  <RadioGroupCard
                    value="asserted"
                    title={t("assuranceAsserted")}
                    description={t("assuranceAssertedHelp")}
                  />
                </RadioGroup>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <ListField
                  label={t("allowDomainsLabel")}
                  hint={t("allowDomainsHelp")}
                  value={value.userAllowDomains}
                  onChange={(v) => set("userAllowDomains", v)}
                  placeholder="kommun.se"
                  disabled={disabled}
                />
                <ListField
                  label={t("allowEmailsLabel")}
                  hint={t("allowEmailsHelp")}
                  value={value.userAllowEmails}
                  onChange={(v) => set("userAllowEmails", v)}
                  placeholder="anna@kommun.se"
                  disabled={disabled}
                />
                <ListField
                  label={t("denyEmailsLabel")}
                  hint={t("denyEmailsHelp")}
                  value={value.userDenyEmails}
                  onChange={(v) => set("userDenyEmails", v)}
                  placeholder="spam@kommun.se"
                  disabled={disabled}
                />
                <ListField
                  label={t("tenantsLabel")}
                  hint={t("tenantsHelp")}
                  value={value.allowedTenants}
                  onChange={(v) => set("allowedTenants", v)}
                  placeholder="Storstad"
                  disabled={disabled}
                />
              </div>
            </div>

            {/* --- Per-person access (ABAC bindings) --- */}
            <div className="border-border-subtle grid gap-2 rounded-lg border p-3">
              <div className="grid gap-0.5">
                <Label>{t("bindingsLabel")}</Label>
                <p className="text-muted-foreground text-[11px]">{t("bindingsHelp")}</p>
                <p className="text-muted-foreground text-[11px] italic">{t("narrowOnlyNote")}</p>
              </div>

              {collectionTagOptions.length === 0 ? (
                <p className="text-muted-foreground text-[11px] italic">{t("noTags")}</p>
              ) : (
                <>
                  {value.bindings.map((b, i) => (
                    <div key={i} className="flex flex-wrap items-center gap-2">
                      <Select
                        value={b.claimType}
                        onValueChange={(v) =>
                          v && updateBinding(i, { claimType: v as "role" | "group" })
                        }
                        disabled={disabled}
                      >
                        <SelectTrigger className="w-28">
                          <SelectValue>{(v) => t(`claimType.${String(v)}`)}</SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="role">{t("claimType.role")}</SelectItem>
                          <SelectItem value="group">{t("claimType.group")}</SelectItem>
                        </SelectContent>
                      </Select>
                      <Input
                        value={b.claimValue}
                        onChange={(e) => updateBinding(i, { claimValue: e.target.value })}
                        placeholder={t("claimValuePlaceholder")}
                        className="w-40 flex-1"
                        disabled={disabled}
                      />
                      <span className="text-muted-foreground text-xs">{t("bindingArrow")}</span>
                      <Select
                        value={b.tagKey || collectionTagOptions[0]?.key}
                        onValueChange={(v) => v && updateBinding(i, { tagKey: v })}
                        disabled={disabled}
                      >
                        <SelectTrigger className="w-44">
                          <SelectValue>
                            {(v) =>
                              collectionTagOptions.find((o) => o.key === v)?.label ??
                              String(v ?? "")
                            }
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          {collectionTagOptions.map((o) => (
                            <SelectItem key={o.key} value={o.key}>
                              {o.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() => removeBinding(i)}
                        disabled={disabled}
                        aria-label={t("removeBinding")}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  ))}
                  <div className="flex items-center justify-between gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={addBinding}
                      disabled={disabled}
                    >
                      <Plus className="size-4" />
                      {t("addBinding")}
                    </Button>
                    {value.bindings.length > 0 ? (
                      <div className="grid gap-1 text-right">
                        <Label className="text-[11px]">{t("unmappedLabel")}</Label>
                        <Select
                          value={value.unmappedUserAccess}
                          onValueChange={(v) =>
                            v && set("unmappedUserAccess", v as "none" | "ceiling")
                          }
                          disabled={disabled}
                        >
                          <SelectTrigger className="w-44">
                            <SelectValue>{(v) => t(`unmapped.${String(v)}`)}</SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">{t("unmapped.none")}</SelectItem>
                            <SelectItem value="ceiling">{t("unmapped.ceiling")}</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    ) : null}
                  </div>
                </>
              )}
            </div>

            {/* The line: bindings only narrow collections per person. Anything
                that differs on another axis — or needs to widen — is a separate
                grant, not a binding. */}
            <Alert>
              <Info />
              <AlertTitle>{t("separateGrantTitle")}</AlertTitle>
              <AlertDescription>{t("separateGrantBody")}</AlertDescription>
            </Alert>
          </>
        ) : (
          <p className="border-border-subtle text-muted-foreground rounded-lg border border-dashed p-3 text-xs leading-relaxed">
            {t("identityOffHint")}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function ListField({
  label,
  hint,
  value,
  onChange,
  placeholder,
  disabled,
}: {
  label: string;
  hint: string;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  disabled?: boolean;
}) {
  return (
    <div className="grid gap-1.5">
      <Label className="text-[12px]">{label}</Label>
      <Textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        rows={2}
        disabled={disabled}
        className="min-h-[58px] text-sm"
      />
      <p className="text-muted-foreground text-[11px]">{hint}</p>
    </div>
  );
}
