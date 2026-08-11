"use client";

/**
 * The connection's model-admin surface — the derived
 * `/mcp/openwebui-admin/{connectionId}` endpoint (and its OpenAPI tool-server
 * projection, which is what OpenWebUI itself consumes). Nothing is created:
 * the surface exists for every connection, gated by the explicit-only
 * `openwebui_admin` capability on whichever grant's bearer is presented.
 * Replaces the per-connection `openwebui-models` endpoint rows.
 */
import { useTranslations } from "next-intl";

import { CopyRow } from "@/components/ui/copy-row";

export function AdminSurfacePanel({
  connectionId,
  baseUrl,
}: {
  connectionId: string;
  /** The deployment's public base URL (server-resolved). */
  baseUrl: string;
}) {
  const t = useTranslations("OpenWebUI.adminSurface");
  const root = `${baseUrl.replace(/\/+$/, "")}/mcp/openwebui-admin/${connectionId}`;
  return (
    <div className="grid gap-2.5">
      <CopyRow label={t("mcpLabel")} value={root} copyAria={t("copy")} />
      <CopyRow label={t("openapiLabel")} value={`${root}/openapi.json`} copyAria={t("copy")} />
      <p className="text-muted-foreground text-[12px] leading-relaxed">{t("hint")}</p>
    </div>
  );
}
