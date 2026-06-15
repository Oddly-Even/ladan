"use client";

import { useEffect, useState } from "react";
import { Braces, Copy, ExternalLink, KeyRound } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { Link } from "@/i18n/navigation";
import { subscribeBearer, takeBearer } from "../../_components/bearer-handoff";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Card } from "@/components/ui/card";
import { CodeBlock } from "@/components/ai-elements/code-block";
import { InputGroupButton } from "@/components/ui/input-group";
import { McpIcon } from "@/components/mcp-icon";
import { CopyRow } from "@/components/ui/copy-row";

export type ConnectEndpoint = {
  slug: string;
  name: string;
  mcpUrl: string;
  openApiUrl: string;
};

/**
 * The Access (grant) side of "Connect": the endpoint URL(s) this grant can reach
 * plus the one-time bearer, on one screen. The bearer arrives through the
 * in-memory handoff (bearer-handoff.ts): consumed once on mount after create,
 * and delivered live via subscription on rotate-in-place. Once shown it's gone
 * — the grant must be rotated to mint a new one. Mirrors the server-side
 * ConnectPanel so both surfaces read consistently.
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
 * Claude Code, opencode, and most MCP clients read) for ONE endpoint — the
 * config lives inside that endpoint's accordion, so each is a standalone
 * single-server snippet. Keyed off the grant name; when the grant resolves to
 * several endpoints the key gets a per-endpoint suffix so the keys stay unique
 * if an operator pastes more than one. The bearer is inlined only while it's
 * still revealed; afterwards a placeholder keeps the snippet shape intact
 * without leaking a stale token.
 */
function buildEndpointConfig(
  name: string,
  endpoint: ConnectEndpoint,
  bearer: string | null,
  multiple: boolean,
): string {
  const token = bearer ?? BEARER_PLACEHOLDER;
  const base = configKeyBase(name);
  const key = multiple ? `${base}-${endpoint.slug}` : base;
  return JSON.stringify(
    {
      mcpServers: {
        [key]: {
          type: "http",
          url: endpoint.mcpUrl,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  );
}

export function ApiKeyConnectPanel({
  apiKeyId,
  name,
  ceilinged,
  endpoints,
}: {
  apiKeyId: string;
  name: string;
  /** True when the grant has a collection ceiling (its endpoint list is anchored + short). */
  ceilinged: boolean;
  endpoints: ConnectEndpoint[];
}) {
  const t = useTranslations("ApiKeys.connect");
  const [bearer, setBearer] = useState<string | null>(null);
  // An unceilinged grant reaches every data endpoint, which is noise on this
  // page — collapse the list to the summary line and let the operator expand on
  // demand. A ceilinged grant's endpoints are few (the endpoints wired to its
  // collections), so we list them inline.
  const isAll = !ceilinged;
  const [expanded, setExpanded] = useState(!isAll);
  const showEndpointBlocks = !isAll || expanded;

  useEffect(() => {
    // Consume a bearer parked before this panel mounted (create → navigate),
    // then stay subscribed for one stashed while mounted (rotate-in-place).
    // Wrapped in an async reader (deferred-setState pattern) so the update
    // doesn't fire synchronously inside the effect body.
    const read = async () => {
      const parked = takeBearer(apiKeyId);
      if (parked) setBearer(parked);
    };
    void read();
    return subscribeBearer(apiKeyId, setBearer);
  }, [apiKeyId]);

  function copy(value: string, label: string) {
    void navigator.clipboard.writeText(value);
    toast.success(t("toastCopied", { label }));
  }

  const multiple = endpoints.length > 1;

  return (
    <Card className="mt-5 grid gap-4 px-[22px] py-5">
      <div className="grid gap-1.5">
        <span className="text-muted-foreground font-mono text-[10.5px] font-medium tracking-[0.08em] uppercase">
          {t("title")}
        </span>
        <p className="text-muted-foreground max-w-[78ch] text-[13.5px] leading-[1.55]">
          {t("subtitle")}
        </p>
      </div>

      {bearer !== null ? (
        <CopyRow
          icon={KeyRound}
          label={t("tokenLabel")}
          copyAria={t("copyAriaLabel", { label: t("tokenLabel") })}
          value={bearer}
          hint={t("tokenHintReveal")}
          onCopy={copy}
        />
      ) : null}

      <div className="grid gap-3.5">
        <span className="text-foreground text-[13px] font-semibold">
          {isAll ? t("reachesAll") : t("reachesCount", { count: endpoints.length })}
        </span>

        {endpoints.length === 0 ? (
          <p className="text-muted-foreground text-[13px] italic">{t("noEndpoints")}</p>
        ) : (
          <div className="grid gap-3.5">
            {showEndpointBlocks ? (
              <Accordion className="grid gap-3.5" defaultValue={[endpoints[0]!.slug]}>
                {endpoints.map((ep) => (
                  <AccordionItem
                    key={ep.slug}
                    value={ep.slug}
                    className="overflow-hidden rounded-lg border"
                  >
                    <AccordionTrigger className="bg-surface-2 rounded-none px-4 py-[13px] text-[14px] font-semibold hover:no-underline">
                      <span className="flex min-w-0 items-center gap-2.5">
                        <McpIcon
                          className="text-muted-foreground size-4 shrink-0"
                          strokeWidth={1.75}
                          aria-hidden
                        />
                        <span className="truncate">{ep.name}</span>
                      </span>
                    </AccordionTrigger>
                    <AccordionContent className="px-4 pt-0.5 pb-[18px]">
                      <div className="grid gap-3.5">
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
                        {(() => {
                          const configJson = buildEndpointConfig(name, ep, bearer, multiple);
                          return (
                            <div className="bg-background overflow-hidden rounded-lg border">
                              <div className="bg-surface-2 border-border-subtle flex items-center gap-2 border-b px-3 py-2">
                                <span className="text-muted-foreground flex items-center gap-1.5 font-mono text-[10.5px] font-medium tracking-[0.08em] uppercase">
                                  <Braces aria-hidden className="size-3.5" strokeWidth={1.75} />
                                  {t("configLabel")}
                                </span>
                                <span className="flex-1" />
                                <InputGroupButton
                                  size="icon-xs"
                                  onClick={() => copy(configJson, t("configLabel"))}
                                  aria-label={t("copyAriaLabel", { label: t("configLabel") })}
                                >
                                  <Copy />
                                </InputGroupButton>
                              </div>
                              <CodeBlock
                                code={configJson}
                                language="json"
                                className="rounded-none border-0"
                              />
                            </div>
                          );
                        })()}
                        <p className="text-muted-foreground text-[13px]">
                          {bearer ? t("configHintReveal") : t("configHintGone")}
                        </p>
                        <Link
                          href={`/mcp-servers/${ep.slug}`}
                          className="text-brand-strong hover:text-brand inline-flex w-fit items-center gap-1.5 text-[13px] font-semibold transition-colors"
                        >
                          {ep.name}
                          <ExternalLink className="size-3.5" aria-hidden />
                          <span className="sr-only">{t("viewEndpoint")}</span>
                        </Link>
                      </div>
                    </AccordionContent>
                  </AccordionItem>
                ))}
              </Accordion>
            ) : null}
            {isAll ? (
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                className="text-muted-foreground hover:text-foreground w-fit text-[13px] font-medium transition-colors"
              >
                {expanded ? t("hideEndpoints") : t("showEndpoints", { count: endpoints.length })}
              </button>
            ) : null}
          </div>
        )}
      </div>
    </Card>
  );
}
