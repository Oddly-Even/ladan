"use client";

import { useTranslations } from "next-intl";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type AuthMode = "api_key" | "oauth" | "enterprise_oauth" | "none";

/**
 * Per-server auth picker: `auth_mode` dropdown + tri-state oauth scope
 * override. Shared across the server-creation and settings surfaces so they
 * configure auth identically.
 *
 * `inherit=true` saves `required_scopes=NULL` (deployment-default
 * inheritance); `inherit=false` saves the explicit `scopes` array (empty
 * array = "no scope check").
 */
export function AuthSection({
  mode,
  inherit,
  scopes,
  grantOptions = [],
  grantId = null,
  onModeChange,
  onInheritChange,
  onScopesChange,
  onGrantChange,
}: {
  mode: AuthMode;
  inherit: boolean;
  scopes: string[];
  /** Grants selectable as the oauth endpoint's backing scope (collection ceiling + ABAC bindings). */
  grantOptions?: { id: string; name: string }[];
  grantId?: string | null;
  onModeChange: (m: AuthMode) => void;
  onInheritChange: (v: boolean) => void;
  onScopesChange: (s: string[]) => void;
  onGrantChange?: (id: string | null) => void;
}) {
  const t = useTranslations("McpServers.authMode");
  const NO_GRANT = "__none__";
  return (
    <div className="border-border grid gap-3 rounded-lg border p-4">
      <div className="grid gap-2">
        <Label htmlFor="t-auth-mode">{t("label")}</Label>
        <Select value={mode} onValueChange={(v) => v && onModeChange(v as AuthMode)}>
          <SelectTrigger id="t-auth-mode" className="w-full min-w-0">
            <SelectValue>
              {(v: unknown) =>
                v === "oauth"
                  ? t("oauth")
                  : v === "enterprise_oauth"
                    ? t("enterpriseOauth")
                    : v === "none"
                      ? t("none")
                      : t("apiKey")
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="api_key">{t("apiKey")}</SelectItem>
            <SelectItem value="oauth">{t("oauth")}</SelectItem>
            <SelectItem value="enterprise_oauth">{t("enterpriseOauth")}</SelectItem>
            <SelectItem value="none">{t("none")}</SelectItem>
          </SelectContent>
        </Select>
        <p className="text-muted-foreground text-[11px] leading-relaxed">
          {mode === "api_key"
            ? t("apiKeyHelp")
            : mode === "oauth"
              ? t("oauthHelp")
              : mode === "enterprise_oauth"
                ? t("enterpriseOauthHelp")
                : t("noneHelp")}
        </p>
      </div>

      {mode === "oauth" || mode === "enterprise_oauth" ? (
        <div className="border-border bg-surface-2/40 mt-1 grid gap-3 rounded-md border p-3">
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={inherit}
              onChange={(e) => onInheritChange(e.target.checked)}
            />
            <div className="grid gap-0.5">
              <span className="font-medium">{t("inheritDefaults")}</span>
              <span className="text-muted-foreground text-[11px]">{t("inheritDefaultsHelp")}</span>
            </div>
          </label>

          {!inherit ? (
            <div className="grid gap-1.5">
              <Label htmlFor="t-scopes-override">{t("overrideLabel")}</Label>
              <Input
                id="t-scopes-override"
                placeholder="mcp:knowledge.search mcp:admin"
                value={scopes.join(" ")}
                onChange={(e) =>
                  onScopesChange(
                    e.target.value
                      .split(/\s+/)
                      .map((s) => s.trim())
                      .filter((s) => s.length > 0),
                  )
                }
              />
              <p className="text-muted-foreground text-[11px]">
                {scopes.length === 0 ? t("overrideEmptyHelp") : t("overrideHelp")}
              </p>
            </div>
          ) : null}

          {onGrantChange ? (
            <div className="grid gap-1.5">
              <Label htmlFor="t-grant">{t("grantLabel")}</Label>
              <Select
                value={grantId ?? NO_GRANT}
                onValueChange={(v) => onGrantChange(v === NO_GRANT ? null : v)}
              >
                <SelectTrigger id="t-grant" className="w-full min-w-0">
                  <SelectValue>
                    {(v: unknown) =>
                      v && v !== NO_GRANT
                        ? (grantOptions.find((g) => g.id === v)?.name ?? String(v))
                        : t("grantNone")
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_GRANT}>{t("grantNone")}</SelectItem>
                  {grantOptions.map((g) => (
                    <SelectItem key={g.id} value={g.id}>
                      {g.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-muted-foreground text-[11px]">{t("grantHelp")}</p>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
