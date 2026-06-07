"use client";

import { useEffect, useState } from "react";
import { Braces, Copy, ExternalLink, KeyRound } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { McpIcon } from "@/components/mcp-icon";

type IconComponent = React.ComponentType<{ className?: string; strokeWidth?: number }>;

export type ConnectEndpoint = {
  slug: string;
  name: string;
  mcpUrl: string;
  openApiUrl: string;
};

const STORAGE_PREFIX = "api-key-bearer:";

/**
 * The Access (grant) side of "Connect": the endpoint URL(s) this grant can reach
 * plus the one-time bearer, on one screen. The bearer is hydrated from
 * sessionStorage exactly once after create/rotate (same mechanism the old reveal
 * banner used); after that it's gone and the grant must be rotated to mint a new
 * one. Mirrors the server-side ConnectPanel so both surfaces read consistently.
 */
/** Placeholder shown in the config snippet once the one-time bearer is gone. */
const BEARER_PLACEHOLDER = "<your-bearer-token>";

/** Grant name → a safe MCP server key (lowercase, hyphenated, ascii-ish). */
function configKeyBase(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "knowledge";
}

/**
 * Build a client-agnostic MCP config snippet (the standard `mcpServers` shape
 * Claude Code, opencode, and most MCP clients read). Keyed off the grant name;
 * a grant that resolves to several endpoints gets a per-endpoint suffix so the
 * keys stay unique. The bearer is inlined only while it's still revealed;
 * afterwards a placeholder keeps the snippet shape intact without leaking a
 * stale token.
 */
function buildClientConfig(
  name: string,
  endpoints: ConnectEndpoint[],
  bearer: string | null,
): string {
  const token = bearer ?? BEARER_PLACEHOLDER;
  const base = configKeyBase(name);
  const servers: Record<string, unknown> = {};
  for (const ep of endpoints) {
    const key = endpoints.length === 1 ? base : `${base}-${ep.slug}`;
    servers[key] = {
      type: "http",
      url: ep.mcpUrl,
      headers: { Authorization: `Bearer ${token}` },
    };
  }
  return JSON.stringify({ mcpServers: servers }, null, 2);
}

export function ApiKeyConnectPanel({
  apiKeyId,
  name,
  scopeKind,
  endpoints,
  spansMultipleModels = false,
}: {
  apiKeyId: string;
  name: string;
  scopeKind: "all" | "restricted";
  endpoints: ConnectEndpoint[];
  /** Grant's collections span >1 embedding model ⇒ explain the multiple URLs. */
  spansMultipleModels?: boolean;
}) {
  const t = useTranslations("ApiKeys.connect");
  const [bearer, setBearer] = useState<string | null>(null);
  // A global ("all") grant reaches every data endpoint, which is noise on this
  // page — collapse the list to the summary line and let the operator expand on
  // demand. A restricted grant's endpoints are few and explicitly chosen, so we
  // list them inline.
  const isAll = scopeKind === "all";
  const [expanded, setExpanded] = useState(!isAll);
  const showEndpointBlocks = !isAll || expanded;
  const storageKey = STORAGE_PREFIX + apiKeyId;

  useEffect(() => {
    let alive = true;
    // sessionStorage is client-only, so the one-time bearer is read after mount.
    // Wrapped in an async reader (mirrors the deferred-setState pattern) so the
    // update doesn't fire synchronously inside the effect body.
    const read = async () => {
      const value = window.sessionStorage.getItem(storageKey);
      if (value && alive) {
        setBearer(value);
        window.sessionStorage.removeItem(storageKey);
      }
    };
    read();
    return () => {
      alive = false;
    };
  }, [storageKey]);

  function copy(value: string, label: string) {
    void navigator.clipboard.writeText(value);
    toast.success(t("toastCopied", { label }));
  }

  const configJson = buildClientConfig(name, endpoints, bearer);

  return (
    <Card className="mt-5 grid gap-4 px-4 py-4">
      <div className="grid gap-0.5">
        <span className="text-muted-foreground text-[10px] font-medium tracking-wide uppercase">
          {t("title")}
        </span>
        <p className="text-muted-foreground text-[12px]">{t("subtitle")}</p>
      </div>

      <CopyRow
        icon={KeyRound}
        label={t("tokenLabel")}
        copyAria={t("copyAriaLabel", { label: t("tokenLabel") })}
        value={bearer}
        hint={bearer ? t("tokenHintReveal") : t("tokenHintGone")}
        onCopy={copy}
      />

      <div className="grid gap-2">
        <span className="text-muted-foreground text-[12px] font-medium">
          {isAll ? t("reachesAll") : t("reachesCount", { count: endpoints.length })}
        </span>

        {spansMultipleModels ? (
          <p className="text-muted-foreground text-[12px]">{t("multiModelNote")}</p>
        ) : null}

        {endpoints.length === 0 ? (
          <p className="text-muted-foreground text-[12px] italic">{t("noEndpoints")}</p>
        ) : (
          <div className="grid gap-4">
            {showEndpointBlocks
              ? endpoints.map((ep) => (
                  <div key={ep.slug} className="grid gap-2">
                    <Link
                      href={`/mcp-servers/${ep.slug}`}
                      className="text-foreground hover:text-brand inline-flex w-fit items-center gap-1.5 text-[12px] font-medium transition-colors"
                    >
                      {ep.name}
                      <ExternalLink className="size-3" aria-hidden />
                      <span className="sr-only">{t("viewEndpoint")}</span>
                    </Link>
                    <CopyRow
                      icon={McpIcon}
                      label={t("mcpUrlLabel")}
                      copyAria={t("copyAriaLabel", { label: t("mcpUrlLabel") })}
                      value={ep.mcpUrl}
                      onCopy={copy}
                    />
                    <CopyRow
                      icon={Braces}
                      label={t("openapiUrlLabel")}
                      copyAria={t("copyAriaLabel", { label: t("openapiUrlLabel") })}
                      value={ep.openApiUrl}
                      onCopy={copy}
                    />
                  </div>
                ))
              : null}
            {isAll ? (
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                className="text-muted-foreground hover:text-foreground w-fit text-[12px] font-medium transition-colors"
              >
                {expanded ? t("hideEndpoints") : t("showEndpoints", { count: endpoints.length })}
              </button>
            ) : null}
          </div>
        )}
      </div>

      {endpoints.length > 0 ? (
        <div className="grid gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground flex items-center gap-1.5 text-[10px] font-medium tracking-wide uppercase">
              <Braces aria-hidden className="size-4" strokeWidth={1.75} />
              {t("configLabel")}
            </span>
            <InputGroupButton
              size="icon-xs"
              onClick={() => copy(configJson, t("configLabel"))}
              aria-label={t("copyAriaLabel", { label: t("configLabel") })}
            >
              <Copy />
            </InputGroupButton>
          </div>
          <pre className="bg-muted/50 overflow-x-auto rounded-md p-3 font-mono text-[11px] leading-relaxed">
            {configJson}
          </pre>
          <p className="text-muted-foreground text-[12px]">
            {bearer ? t("configHintReveal") : t("configHintGone")}
          </p>
        </div>
      ) : null}
    </Card>
  );
}

function CopyRow({
  icon: Icon,
  label,
  copyAria,
  value,
  hint,
  onCopy,
}: {
  icon: IconComponent;
  label: string;
  copyAria: string;
  value: string | null;
  hint?: string;
  onCopy: (value: string, label: string) => void;
}) {
  return (
    <div className="grid gap-0.5">
      <span className="text-muted-foreground flex items-center gap-1.5 text-[10px] font-medium tracking-wide uppercase">
        <Icon aria-hidden className="size-4" strokeWidth={1.75} />
        {label}
      </span>
      <InputGroup className="bg-muted/50">
        <InputGroupInput
          readOnly
          value={value ?? "••••••••••••"}
          title={value ?? undefined}
          className="font-mono text-[12px]"
        />
        {/* No copy affordance when there's nothing to copy (e.g. the one-time
            bearer after it's been revealed) — a disabled icon just reads as a
            dead button. The hint below explains why it's gone. */}
        {value !== null ? (
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              size="icon-xs"
              onClick={() => onCopy(value, label)}
              aria-label={copyAria}
            >
              <Copy />
            </InputGroupButton>
          </InputGroupAddon>
        ) : null}
      </InputGroup>
      {hint ? <p className="text-muted-foreground text-[12px]">{hint}</p> : null}
    </div>
  );
}
