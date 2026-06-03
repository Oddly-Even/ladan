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

export type AuthMode = "api_key" | "oauth" | "none";

/**
 * Per-server auth picker: `auth_mode` dropdown + tri-state oauth scope
 * override. Shared by the template-picker wizard and the unified-server
 * dialog so both surfaces configure auth identically.
 *
 * `inherit=true` saves `required_scopes=NULL` (deployment-default
 * inheritance); `inherit=false` saves the explicit `scopes` array (empty
 * array = "no scope check").
 */
export function AuthSection({
  mode,
  inherit,
  scopes,
  onModeChange,
  onInheritChange,
  onScopesChange,
}: {
  mode: AuthMode;
  inherit: boolean;
  scopes: string[];
  onModeChange: (m: AuthMode) => void;
  onInheritChange: (v: boolean) => void;
  onScopesChange: (s: string[]) => void;
}) {
  const t = useTranslations("McpServers.authMode");
  return (
    <div className="border-border grid gap-3 rounded-lg border p-4">
      <div className="grid gap-3 lg:grid-cols-[minmax(320px,0.7fr)_minmax(0,1fr)]">
        <div className="grid content-start gap-2">
          <Label htmlFor="t-auth-mode">{t("label")}</Label>
          <Select value={mode} onValueChange={(v) => v && onModeChange(v as AuthMode)}>
            <SelectTrigger id="t-auth-mode" className="w-full min-w-0">
              <SelectValue>
                {(v: unknown) =>
                  v === "oauth" ? t("oauth") : v === "none" ? t("none") : t("apiKey")
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="api_key">{t("apiKey")}</SelectItem>
              <SelectItem value="oauth">{t("oauth")}</SelectItem>
              <SelectItem value="none">{t("none")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <p className="text-muted-foreground self-end text-[11px] leading-relaxed md:self-center">
          {mode === "api_key" ? t("apiKeyHelp") : mode === "oauth" ? t("oauthHelp") : t("noneHelp")}
        </p>
      </div>

      {mode === "oauth" ? (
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
        </div>
      ) : null}
    </div>
  );
}
