"use client";

import { Copy } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

/**
 * Surfaces the OpenAPI tool-server URL for this MCP server — the second
 * protocol projection of the same row (alongside the MCP endpoint shown in the
 * page header). Rendered only for `api_key` / `none` servers (the page gates
 * this); `oauth` servers aren't projected over OpenAPI. Lets an operator copy
 * the spec URL straight into OpenWebUI's "OpenAPI tool server" field.
 */
export function OpenApiUrlPanel({ specUrl }: { specUrl: string }) {
  const t = useTranslations("McpServers.protocols");

  function copy() {
    void navigator.clipboard.writeText(specUrl);
    toast.success(t("toastCopied"));
  }

  return (
    <Card className="mb-8 grid gap-2 px-4 py-3">
      <div className="grid gap-0.5">
        <span className="text-muted-foreground text-[10px] font-medium tracking-wide uppercase">
          {t("openapiUrlLabel")}
        </span>
        <div className="flex min-w-0 items-center gap-2">
          <code className="min-w-0 flex-1 truncate font-mono text-[12px]" title={specUrl}>
            {specUrl}
          </code>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={copy}
            aria-label={t("copyAriaLabel")}
          >
            <Copy className="size-3.5" />
            {t("copy")}
          </Button>
        </div>
      </div>
      <p className="text-muted-foreground text-[12px]">{t("openapiHint")}</p>
    </Card>
  );
}
