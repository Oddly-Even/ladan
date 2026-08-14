import type { Metadata } from "next";
import { KeyRound } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { listProviderCredentials } from "@/lib/providers/credentials";
import { listEmbeddingModelUsage, listEmbeddingModels } from "@/lib/providers/embedding-models";
import { listCompletionModelUsage, listCompletionModels } from "@/lib/providers/completion-models";
import { listRerankModelUsage, listRerankModels } from "@/lib/providers/rerank-models";
import { listTranscriptionModels } from "@/lib/providers/transcription-models";
import { listModelCostSummary } from "@/lib/usage/summary";
import { listModelMigrations } from "@/lib/migrate/orchestrate";
import { Card, CardContent, CardHeader, CardSectionHeader } from "@/components/ui/card";
import { ModelKindIcon } from "@/components/model-kind-icon";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NewCredentialDialog } from "./new-credential-dialog";
import { NewModelDialog } from "./new-model-dialog";
import { ModelRow } from "./model-row";
import { CompletionModelRow } from "./completion-model-row";
import { RerankModelRow } from "./rerank-model-row";
import { TranscriptionModelRow } from "./transcription-model-row";
import { DeleteProviderButton } from "./delete-provider-button";
import { EditCredentialButton } from "./edit-credential-button";
import { LocalityBadge } from "@/components/confidentiality/locality-badge";
import { ModelMigrationsPanel } from "./model-migrations-panel";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Providers.page");
  return { title: t("metaTitle") };
}

export default async function ProvidersPage() {
  await requireCan("manage", "Provider");
  const t = await getTranslations("Providers.page");
  const [
    credentials,
    embeddingModels,
    completionModels,
    rerankModels,
    transcriptionModels,
    embeddingUsage,
    completionUsage,
    rerankUsage,
    modelCosts,
  ] = await Promise.all([
    listProviderCredentials(),
    listEmbeddingModels(),
    listCompletionModels(),
    listRerankModels(),
    listTranscriptionModels(),
    listEmbeddingModelUsage(),
    listCompletionModelUsage(),
    listRerankModelUsage(),
    listModelCostSummary(),
  ]);
  const migrations = await listModelMigrations();

  const credentialOptions = credentials.map((c) => ({
    id: c.id,
    label: c.label,
    kind: c.kind,
    dataLocality: c.dataLocality,
  }));
  const credentialLabelById = new Map(credentials.map((c) => [c.id, c.label]));
  const labelFor = (id: string) => credentialLabelById.get(id) ?? id;

  function sectionHeader(kind: "embedding" | "completion" | "rerank" | "transcription") {
    const titles = {
      embedding: t("embeddingSectionTitle"),
      completion: t("chatSectionTitle"),
      rerank: t("rerankSectionTitle"),
      transcription: t("transcriptionSectionTitle"),
    } as const;
    return (
      <CardSectionHeader
        className="bg-surface-2"
        label={
          <>
            <ModelKindIcon kind={kind} className="size-3.5" strokeWidth={1.5} />
            {titles[kind]}
          </>
        }
      />
    );
  }

  // TableHead already supplies the surface-2 / mono / 10.5px / tracking eyebrow
  // styling; here we only set the per-column width and alignment. Proportional
  // (%) widths sum to 100% so a table-fixed layout never overflows its card
  // (no horizontal scroll) and the column rhythm holds at any viewport width.
  function columnHead(label: string, className = "") {
    return <TableHead className={`whitespace-nowrap ${className}`}>{label}</TableHead>;
  }

  function sectionEmpty(
    kind: "embedding" | "completion" | "rerank" | "transcription",
    defaultTab: "embedding" | "chat" | "rerank" | "transcription",
    title: string,
    description: string,
  ) {
    return (
      <div className="flex items-center justify-between gap-4 px-4 py-5">
        <div className="flex items-center gap-3.5">
          <div className="bg-surface-1 ring-foreground/10 text-muted-foreground flex size-10 items-center justify-center rounded-lg ring-1">
            <ModelKindIcon kind={kind} className="size-5" strokeWidth={1.5} />
          </div>
          <div className="grid gap-0.5">
            <span className="text-foreground text-[14px] font-medium tracking-[-0.01em]">
              {title}
            </span>
            <span className="text-muted-foreground text-[13px]">{description}</span>
          </div>
        </div>
        <NewModelDialog credentials={credentialOptions} defaultTab={defaultTab} variant="outline" />
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        action={
          <div className="flex items-center gap-2">
            <NewCredentialDialog variant="outline" />
            <NewModelDialog credentials={credentialOptions} />
          </div>
        }
      />

      <ModelMigrationsPanel
        migrations={migrations.map((m) => ({
          id: m.id,
          fromModelName: m.fromModelName,
          toModelName: m.toModelName,
          status: m.status,
        }))}
      />

      {credentials.length === 0 ? (
        <EmptyState
          icon={<KeyRound className="size-5" strokeWidth={1.5} />}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
          primaryAction={<NewCredentialDialog />}
        />
      ) : (
        <div className="grid gap-5">
          <Card className="gap-0 py-0">
            {sectionHeader("embedding")}
            <CardContent className="px-0">
              {embeddingModels.length === 0 ? (
                sectionEmpty(
                  "embedding",
                  "embedding",
                  t("embeddingEmptyTitle"),
                  t("embeddingEmptyDescription"),
                )
              ) : (
                <Table className="table-fixed">
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      {/* Model is the only width-less column, so it absorbs the
                          slack and the table fills its card without ever
                          overflowing (no horizontal scroll). The rest are fixed
                          widths sized to fit their mono header so nothing clips. */}
                      {columnHead(t("columns.model"), "px-4")}
                      {columnHead(t("columns.providers"), "w-40")}
                      {columnHead(t("columns.dim"), "w-16")}
                      {columnHead(t("columns.chunkOverlap"), "w-40")}
                      {columnHead(t("columns.prefixes"), "w-32")}
                      {columnHead(t("columns.cost30d"), "w-36 text-right")}
                      <TableHead className="w-16 pr-4 text-right">
                        <span className="sr-only">{t("columns.actions")}</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {embeddingModels.map((m) => (
                      <ModelRow
                        key={m.id}
                        model={{
                          id: m.id,
                          name: m.name,
                          modelName: m.modelName,
                          dim: m.dim,
                          chunkSize: m.chunkSize,
                          chunkOverlap: m.chunkOverlap,
                          passagePrefix: m.passagePrefix ?? "",
                          queryPrefix: m.queryPrefix ?? "",
                          pricingCurrency: m.pricingCurrency,
                          inputPricePerMillion: m.inputPricePerMillion,
                          isDefault: m.isDefault,
                          providerCredentialId: m.providerCredentialId,
                          standbyProviderCredentialId: m.standbyProviderCredentialId,
                          standbyModelName: m.standbyModelName,
                        }}
                        credentials={credentialOptions}
                        providerLabel={labelFor(m.providerCredentialId)}
                        standbyProviderLabel={
                          m.standbyProviderCredentialId
                            ? labelFor(m.standbyProviderCredentialId)
                            : null
                        }
                        standbyDuplicate={embeddingModels.some(
                          (o) =>
                            o.id !== m.id &&
                            o.providerCredentialId === m.standbyProviderCredentialId &&
                            o.modelName === (m.standbyModelName ?? m.modelName),
                        )}
                        usage={
                          embeddingUsage.get(m.id) ?? {
                            collectionCount: 0,
                            uploadedFileCount: 0,
                            toolCount: 0,
                          }
                        }
                        cost={modelCosts.get(m.id) ?? null}
                        migrateTargets={embeddingModels
                          .filter((other) => other.id !== m.id)
                          .map((other) => ({
                            id: other.id,
                            name: other.name,
                            dim: other.dim,
                          }))}
                      />
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          <Card className="gap-0 py-0">
            {sectionHeader("completion")}
            <CardContent className="px-0">
              {completionModels.length === 0 ? (
                sectionEmpty("completion", "chat", t("chatEmptyTitle"), t("chatEmptyDescription"))
              ) : (
                <Table className="table-fixed">
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      {columnHead(t("columns.model"), "px-4")}
                      {columnHead(t("columns.providers"), "w-48")}
                      {columnHead(t("columns.cost30d"), "w-36 text-right")}
                      <TableHead className="w-16 pr-4 text-right">
                        <span className="sr-only">{t("columns.actions")}</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {completionModels.map((m) => (
                      <CompletionModelRow
                        key={m.id}
                        model={{
                          id: m.id,
                          name: m.name,
                          modelName: m.modelName,
                          pricingCurrency: m.pricingCurrency,
                          inputPricePerMillion: m.inputPricePerMillion,
                          outputPricePerMillion: m.outputPricePerMillion,
                          cachedInputPricePerMillion: m.cachedInputPricePerMillion,
                          isDefault: m.isDefault,
                          isHelperDefault: m.isHelperDefault,
                        }}
                        providerLabel={labelFor(m.providerCredentialId)}
                        usage={completionUsage.get(m.id) ?? { serviceCount: 0 }}
                        cost={modelCosts.get(m.id) ?? null}
                      />
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          <Card className="gap-0 py-0">
            {sectionHeader("rerank")}
            <CardContent className="px-0">
              {rerankModels.length === 0 ? (
                sectionEmpty("rerank", "rerank", t("rerankEmptyTitle"), t("rerankEmptyDescription"))
              ) : (
                <Table className="table-fixed">
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      {columnHead(t("columns.model"), "px-4")}
                      {columnHead(t("columns.providers"), "w-48")}
                      {columnHead(t("columns.cost30d"), "w-36 text-right")}
                      <TableHead className="w-16 pr-4 text-right">
                        <span className="sr-only">{t("columns.actions")}</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rerankModels.map((m) => (
                      <RerankModelRow
                        key={m.id}
                        model={{
                          id: m.id,
                          name: m.name,
                          modelName: m.modelName,
                          maxInputTokens: m.maxInputTokens,
                          pricingCurrency: m.pricingCurrency,
                          inputPricePerMillion: m.inputPricePerMillion,
                          isDefault: m.isDefault,
                        }}
                        providerLabel={labelFor(m.providerCredentialId)}
                        usage={rerankUsage.get(m.id) ?? { serviceCount: 0 }}
                        cost={modelCosts.get(m.id) ?? null}
                      />
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          <Card className="gap-0 py-0">
            {sectionHeader("transcription")}
            <CardContent className="px-0">
              {transcriptionModels.length === 0 ? (
                sectionEmpty(
                  "transcription",
                  "transcription",
                  t("transcriptionEmptyTitle"),
                  t("transcriptionEmptyDescription"),
                )
              ) : (
                <Table className="table-fixed">
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      {columnHead(t("columns.model"), "px-4")}
                      {columnHead(t("columns.providers"), "w-48")}
                      {columnHead(t("columns.cost30d"), "w-36 text-right")}
                      <TableHead className="w-16 pr-4 text-right">
                        <span className="sr-only">{t("columns.actions")}</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {transcriptionModels.map((m) => (
                      <TranscriptionModelRow
                        key={m.id}
                        model={{
                          id: m.id,
                          name: m.name,
                          modelName: m.modelName,
                          pricingCurrency: m.pricingCurrency,
                          pricePerMinute: m.pricePerMinute,
                          isDefault: m.isDefault,
                          providerCredentialId: m.providerCredentialId,
                          standbyProviderCredentialId: m.standbyProviderCredentialId,
                          standbyModelName: m.standbyModelName,
                        }}
                        cost={modelCosts.get(m.id) ?? null}
                        credentials={credentialOptions}
                        providerLabel={labelFor(m.providerCredentialId)}
                        standbyProviderLabel={
                          m.standbyProviderCredentialId
                            ? labelFor(m.standbyProviderCredentialId)
                            : null
                        }
                        standbyDuplicate={transcriptionModels.some(
                          (o) =>
                            o.id !== m.id &&
                            o.providerCredentialId === m.standbyProviderCredentialId &&
                            o.modelName === (m.standbyModelName ?? m.modelName),
                        )}
                      />
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          {/* Credentials are setup/rotation chrome, not the page's primary
              object — they live below the model sections. */}
          <Card className="gap-0 py-0">
            <CardHeader className="border-subtle bg-surface-2 flex flex-row items-center justify-between gap-3 border-b py-3">
              <div className="grid min-w-0 gap-0.5">
                <span className="flex items-center gap-2">
                  <KeyRound className="text-muted-foreground size-3.5" strokeWidth={1.5} />
                  <span className="text-muted-foreground font-mono text-[10.5px] font-normal tracking-[0.07em] uppercase">
                    {t("credentialsTitle")}
                  </span>
                </span>
                <p className="text-muted-foreground text-xs">{t("credentialsDescription")}</p>
              </div>
              <NewCredentialDialog />
            </CardHeader>
            <CardContent className="px-0">
              <ul className="divide-border divide-y">
                {credentials.map((c) => {
                  const embeddingCount = embeddingModels.filter(
                    (m) => m.providerCredentialId === c.id,
                  ).length;
                  const completionCount = completionModels.filter(
                    (m) => m.providerCredentialId === c.id,
                  ).length;
                  const rerankCount = rerankModels.filter(
                    (m) => m.providerCredentialId === c.id,
                  ).length;
                  const transcriptionCount = transcriptionModels.filter(
                    (m) => m.providerCredentialId === c.id,
                  ).length;
                  return (
                    <li key={c.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                      <div className="grid min-w-0 gap-0.5">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-[13px] font-medium tracking-[-0.005em]">
                            {c.label}
                          </span>
                          <Badge
                            variant="soft"
                            className="font-mono text-[10px] tracking-wide uppercase"
                          >
                            {c.kind}
                          </Badge>
                          <LocalityBadge locality={c.dataLocality} />
                        </div>
                        <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px]">
                          <span>{t("keyPreview", { preview: c.apiKeyPreview })}</span>
                          {c.baseUrl ? (
                            <>
                              <span aria-hidden>·</span>
                              <span className="truncate">{t("baseUrl", { url: c.baseUrl })}</span>
                            </>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <EditCredentialButton
                          id={c.id}
                          label={c.label}
                          kind={c.kind}
                          baseUrl={c.baseUrl}
                          dataLocality={c.dataLocality}
                        />
                        <DeleteProviderButton
                          id={c.id}
                          label={c.label}
                          embeddingModelCount={embeddingCount}
                          completionModelCount={completionCount}
                          rerankModelCount={rerankCount}
                          transcriptionModelCount={transcriptionCount}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
