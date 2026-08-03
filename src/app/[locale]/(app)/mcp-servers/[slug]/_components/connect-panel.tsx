"use client";

import { BookText, Braces, ChevronRight, Copy, Download } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { Card } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { McpIcon } from "@/components/mcp-icon";

// Structural icon type satisfied by both lucide icons and our brand McpIcon.
type IconComponent = React.ComponentType<{ className?: string; strokeWidth?: number }>;

type AuthMode = "api_key" | "oauth" | "enterprise_oauth" | "none";

type ExposureLabelKey =
  | "exposureCode"
  | "exposureFlatCode"
  | "exposureDiscovery"
  | "exposureDiscoveryCode"
  | "exposureFlat";

/**
 * The server's "Connect" surface — the same MCP server row exposed over two
 * protocols. Every row is reachable over the MCP wire (`/mcp/{slug}`); `api_key`
 * and `none` servers additionally project as an OpenAPI tool server
 * (`/mcp/{slug}/openapi.json`) that OpenWebUI (and any OpenAPI tool host)
 * consumes natively. `oauth` servers stay MCP-only, so the OpenAPI half is
 * hidden and replaced by a one-line note. Replaces the old single-URL
 * OpenApiUrlPanel — see docs/openwebui.md for the full operator flow.
 */
export function ConnectPanel({
  mcpEndpoint,
  openApiUrl,
  authMode,
  defaultExposure,
  docsUrl,
  bridgeUrl,
  needsBridge,
}: {
  mcpEndpoint: string;
  openApiUrl: string | null;
  authMode: AuthMode;
  /** What the bare URL serves: discovery for discovery-default templates (management), flat otherwise. */
  defaultExposure: "flat" | "discovery";
  docsUrl: string;
  bridgeUrl: string;
  needsBridge: boolean;
}) {
  const t = useTranslations("McpServers.protocols.connect");
  const projectable = authMode !== "oauth" && authMode !== "enterprise_oauth";

  // The non-default `?tools=` variants, copyable below the MCP URL. The bare
  // URL already serves the default, so it is not repeated here.
  const exposureVariants: { key: ExposureLabelKey; param: string }[] =
    defaultExposure === "discovery"
      ? [
          { key: "exposureCode", param: "code" },
          { key: "exposureDiscoveryCode", param: "discovery,code" },
          { key: "exposureFlat", param: "flat" },
        ]
      : [
          { key: "exposureCode", param: "code" },
          { key: "exposureFlatCode", param: "flat,code" },
          { key: "exposureDiscovery", param: "discovery" },
        ];

  return (
    <Card className="grid gap-4 px-4 py-4">
      <div className="grid gap-0.5">
        <span className="text-muted-foreground text-[10px] font-medium tracking-wide uppercase">
          {t("title")}
        </span>
        <p className="text-muted-foreground text-[12px]">{t("subtitle")}</p>
      </div>

      <div className="grid gap-3">
        <EndpointRow
          icon={McpIcon}
          label={t("mcpUrlLabel")}
          url={mcpEndpoint}
          hint={t("mcpHint")}
          t={t}
        />

        <Collapsible className="grid gap-1.5">
          <CollapsibleTrigger className="text-foreground hover:text-brand group/exposure flex w-fit items-center gap-1 text-[12px] font-medium transition-colors [&[data-panel-open]_[data-chevron]]:rotate-90">
            <ChevronRight data-chevron className="size-3.5 transition-transform" aria-hidden />
            {t("exposureTitle")}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="grid gap-2 pt-1">
              <p className="text-muted-foreground text-[12px] leading-snug">
                {t(defaultExposure === "discovery" ? "exposureHintDiscovery" : "exposureHintFlat")}
              </p>
              {exposureVariants.map((v) => (
                <ExposureRow
                  key={v.param}
                  label={t(v.key)}
                  url={`${mcpEndpoint}?tools=${v.param}`}
                  t={t}
                />
              ))}
            </div>
          </CollapsibleContent>
        </Collapsible>

        {openApiUrl ? (
          <EndpointRow
            icon={Braces}
            label={t("openapiUrlLabel")}
            url={openApiUrl}
            hint={t("openapiHint")}
            t={t}
          />
        ) : (
          <p className="text-muted-foreground text-[12px] italic">{t("oauthNoOpenapi")}</p>
        )}
      </div>

      {projectable ? (
        <Collapsible className="grid gap-1.5">
          <CollapsibleTrigger className="text-foreground hover:text-brand group/guide flex w-fit items-center gap-1 text-[12px] font-medium transition-colors [&[data-panel-open]_[data-chevron]]:rotate-90">
            <ChevronRight data-chevron className="size-3.5 transition-transform" aria-hidden />
            {t("guideTitle")}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="grid gap-2 pt-1">
              <ol className="text-muted-foreground grid list-decimal gap-1 pl-5 text-[12px] leading-snug">
                <li>{t("step1")}</li>
                <li>{t("step2")}</li>
                <li>{t("step3")}</li>
                <li>{t("step4")}</li>
              </ol>
              <p className="text-muted-foreground border-border border-l-2 pl-3 text-[12px] leading-snug">
                {t("projectionNote")}
                {needsBridge ? <> {t("bridgeNote")}</> : null}
              </p>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <a
                  href={docsUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-foreground hover:text-brand inline-flex items-center gap-1.5 text-[12px] transition-colors"
                >
                  <BookText className="size-3.5" aria-hidden />
                  {t("docsLink")}
                </a>
                {needsBridge ? (
                  <a
                    href={bridgeUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-foreground hover:text-brand inline-flex items-center gap-1.5 text-[12px] transition-colors"
                  >
                    <Download className="size-3.5" aria-hidden />
                    {t("bridgeLink")}
                  </a>
                ) : null}
              </div>
            </div>
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </Card>
  );
}

/** A compact labelled URL + copy row for one `?tools=` variant. */
function ExposureRow({
  label,
  url,
  t,
}: {
  label: string;
  url: string;
  t: ReturnType<typeof useTranslations<"McpServers.protocols.connect">>;
}) {
  function copy() {
    void navigator.clipboard.writeText(url);
    toast.success(t("toastCopied", { label }));
  }

  return (
    <div className="grid gap-0.5">
      <span className="text-muted-foreground text-[11px] font-medium">{label}</span>
      <InputGroup className="bg-muted/50">
        <InputGroupInput readOnly value={url} title={url} className="font-mono text-[12px]" />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            onClick={copy}
            aria-label={t("copyAriaLabel", { label })}
          >
            <Copy />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}

function EndpointRow({
  icon: Icon,
  label,
  url,
  hint,
  t,
}: {
  icon: IconComponent;
  label: string;
  url: string;
  hint: string;
  t: ReturnType<typeof useTranslations<"McpServers.protocols.connect">>;
}) {
  function copy() {
    void navigator.clipboard.writeText(url);
    toast.success(t("toastCopied", { label }));
  }

  return (
    <div className="grid gap-0.5">
      <span className="text-muted-foreground flex items-center gap-1.5 text-[10px] font-medium tracking-wide uppercase">
        <Icon aria-hidden className="size-4" strokeWidth={1.75} />
        {label}
      </span>
      <InputGroup className="bg-muted/50">
        <InputGroupInput readOnly value={url} title={url} className="font-mono text-[12px]" />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            onClick={copy}
            aria-label={t("copyAriaLabel", { label })}
          >
            <Copy />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      <p className="text-muted-foreground text-[12px]">{hint}</p>
    </div>
  );
}
