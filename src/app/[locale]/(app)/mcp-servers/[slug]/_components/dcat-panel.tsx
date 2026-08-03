"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Globe, Loader2, TriangleAlert } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CopyRow } from "@/components/ui/copy-row";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { setMcpServerDcatAction } from "@/app/actions/mcp-servers";
import type { DcatEndpointConfig } from "@/lib/dcat/endpoint-config";

/** EU NAL publisher types relevant to Swedish public-sector deployments. */
const PUBLISHER_TYPES = [
  "http://purl.org/adms/publishertype/LocalAuthority",
  "http://purl.org/adms/publishertype/RegionalAuthority",
  "http://purl.org/adms/publishertype/NationalAuthority",
  "http://purl.org/adms/publishertype/Company",
  "http://purl.org/adms/publishertype/NonProfitOrganisation",
  "http://purl.org/adms/publishertype/Academia-ScientificOrganisation",
] as const;

const publisherTypeKey = (iri: string) => iri.slice(iri.lastIndexOf("/") + 1);

/**
 * DCAT publishing panel on the endpoint detail page: enable/disable the
 * `/dcat/{slug}` surface, edit the publisher metadata DCAT-AP-SE requires,
 * and copy the catalog/feed URLs (the catalog URL is what gets registered at
 * admin.dataportal.se — which requires authMode 'none', hence the warning).
 */
export function DcatPanel({
  serverSlug,
  authMode,
  publicBaseUrl,
  initialConfig,
}: {
  serverSlug: string;
  authMode: "api_key" | "oauth" | "enterprise_oauth" | "none";
  publicBaseUrl: string;
  initialConfig: DcatEndpointConfig | null;
}) {
  const t = useTranslations("McpServers.dcat");
  const [config, setConfig] = useState<DcatEndpointConfig | null>(initialConfig);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [catalogTitle, setCatalogTitle] = useState(initialConfig?.catalogTitle ?? "");
  const [catalogDescription, setCatalogDescription] = useState(
    initialConfig?.catalogDescription ?? "",
  );
  const [publisherName, setPublisherName] = useState(initialConfig?.publisher.name ?? "");
  const [publisherType, setPublisherType] = useState(
    initialConfig?.publisher.type ?? PUBLISHER_TYPES[0],
  );

  const root = `${publicBaseUrl.replace(/\/+$/, "")}/dcat/${encodeURIComponent(serverSlug)}`;
  const enabled = config !== null;
  const formValid =
    catalogTitle.trim().length > 0 &&
    catalogDescription.trim().length > 0 &&
    publisherName.trim().length > 0;

  async function save() {
    setSaving(true);
    try {
      const next: DcatEndpointConfig = {
        catalogTitle: catalogTitle.trim(),
        catalogDescription: catalogDescription.trim(),
        publisher: { name: publisherName.trim(), type: publisherType },
        ...(config?.distributionLicense ? { distributionLicense: config.distributionLicense } : {}),
      };
      const updated = await setMcpServerDcatAction(serverSlug, next);
      setConfig((updated?.dcat as DcatEndpointConfig | null) ?? next);
      setEditing(false);
      toast.success(t("toastSaved"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastError"));
    } finally {
      setSaving(false);
    }
  }

  async function disable() {
    setSaving(true);
    try {
      await setMcpServerDcatAction(serverSlug, null);
      setConfig(null);
      setEditing(false);
      toast.success(t("toastDisabled"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastError"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="grid gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="grid gap-0.5">
          <h2 className="flex items-center gap-1.5 text-sm font-medium">
            <Globe className="size-4" strokeWidth={1.75} aria-hidden />
            {t("title")}
          </h2>
          <p className="text-muted-foreground max-w-2xl text-[12px] leading-relaxed">
            {t("description")}
          </p>
        </div>
        {!enabled && !editing ? (
          <Button type="button" variant="outline" onClick={() => setEditing(true)}>
            {t("enableButton")}
          </Button>
        ) : null}
      </div>

      {enabled && authMode !== "none" ? (
        <Alert>
          <TriangleAlert className="size-4" />
          <AlertDescription className="text-xs">{t("authWarning")}</AlertDescription>
        </Alert>
      ) : null}

      {enabled ? (
        <div className="grid gap-2">
          <CopyRow
            label={t("catalogUrlLabel")}
            value={`${root}/catalog`}
            copyAria={t("copyAria")}
            hint={t("catalogUrlHint")}
          />
          <CopyRow
            label={t("feedUrlLabel")}
            value={`${root}/feed`}
            copyAria={t("copyAria")}
            hint={t("feedUrlHint")}
          />
        </div>
      ) : null}

      {editing || enabled ? (
        <div className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor="dcat-title">{t("catalogTitleLabel")}</Label>
              <Input
                id="dcat-title"
                value={catalogTitle}
                onChange={(e) => setCatalogTitle(e.target.value)}
                placeholder={t("catalogTitlePlaceholder")}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="dcat-publisher">{t("publisherNameLabel")}</Label>
              <Input
                id="dcat-publisher"
                value={publisherName}
                onChange={(e) => setPublisherName(e.target.value)}
                placeholder={t("publisherNamePlaceholder")}
              />
            </div>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="dcat-description">{t("catalogDescriptionLabel")}</Label>
            <Input
              id="dcat-description"
              value={catalogDescription}
              onChange={(e) => setCatalogDescription(e.target.value)}
              placeholder={t("catalogDescriptionPlaceholder")}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="dcat-publisher-type">{t("publisherTypeLabel")}</Label>
            <Select value={publisherType} onValueChange={(v) => v && setPublisherType(v)}>
              <SelectTrigger id="dcat-publisher-type" className="w-full sm:w-80">
                <SelectValue>
                  {(v: string) => t(`publisherType.${publisherTypeKey(v)}`)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {PUBLISHER_TYPES.map((iri) => (
                  <SelectItem key={iri} value={iri}>
                    {t(`publisherType.${publisherTypeKey(iri)}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" onClick={save} disabled={saving || !formValid}>
              {saving ? <Loader2 className="size-4 animate-spin" /> : null}
              {enabled ? t("saveButton") : t("publishButton")}
            </Button>
            {enabled ? (
              <Button type="button" variant="outline" onClick={disable} disabled={saving}>
                {t("disableButton")}
              </Button>
            ) : (
              <Button
                type="button"
                variant="ghost"
                onClick={() => setEditing(false)}
                disabled={saving}
              >
                {t("cancelButton")}
              </Button>
            )}
          </div>
        </div>
      ) : null}
    </Card>
  );
}
