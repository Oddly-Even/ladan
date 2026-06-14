"use client";

import { useTranslations } from "next-intl";
import { Info, Plus, Trash2 } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type AccessBindingRow = {
  claimType: "role" | "group";
  claimValue: string;
  tagKey: string;
};

/**
 * Form state for a grant's end-user (subject) plane. The bindings narrow the
 * grant's collection ceiling per verified end-user on `oauth`-mode endpoints
 * (the grant backs such an endpoint via `mcp_server.grant_id`): a JWT's
 * role/group claims select collection tag keys. `unmappedUserAccess` decides
 * what a verified user matching no binding sees.
 */
export type AccessFormState = {
  unmappedUserAccess: "none" | "ceiling";
  bindings: AccessBindingRow[];
};

export function EndUserAccessCard({
  value,
  onChange,
  collectionTagOptions,
  backingOAuthEndpoints = [],
  disabled,
}: {
  value: AccessFormState;
  onChange: (next: AccessFormState) => void;
  collectionTagOptions: { key: string; label: string }[];
  /** Oauth-mode endpoints backed by this grant. Empty ⇒ the mappings are dormant. */
  backingOAuthEndpoints?: { slug: string; name: string }[];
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
        <p className="text-muted-foreground text-xs leading-relaxed">{t("lead")}</p>

        {/* Dormancy hint: bindings only do anything once this grant backs an
            oauth-mode endpoint. Tell the operator which (or that it's none yet). */}
        {backingOAuthEndpoints.length === 0 ? (
          <Alert>
            <Info />
            <AlertTitle>{t("notAttachedTitle")}</AlertTitle>
            <AlertDescription>{t("notAttachedBody")}</AlertDescription>
          </Alert>
        ) : (
          <p className="text-muted-foreground text-[11px]">
            {t("attachedTo", {
              endpoints: backingOAuthEndpoints.map((e) => e.name).join(", "),
            })}
          </p>
        )}

        {/* --- Per-person access (ABAC bindings, driven by the verified JWT) --- */}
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
                          collectionTagOptions.find((o) => o.key === v)?.label ?? String(v ?? "")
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
                      onValueChange={(v) => v && set("unmappedUserAccess", v as "none" | "ceiling")}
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

        {/* The line: bindings only narrow collections per person. Anything that
            differs on another axis — or needs to widen — is a separate grant. */}
        <Alert>
          <Info />
          <AlertTitle>{t("separateGrantTitle")}</AlertTitle>
          <AlertDescription>{t("separateGrantBody")}</AlertDescription>
        </Alert>
      </CardContent>
    </Card>
  );
}
