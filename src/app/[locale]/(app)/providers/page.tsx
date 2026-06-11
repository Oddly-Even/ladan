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
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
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

  const embeddingByCredential = new Map<string, typeof embeddingModels>();
  for (const m of embeddingModels) {
    const list = embeddingByCredential.get(m.providerCredentialId) ?? [];
    list.push(m);
    embeddingByCredential.set(m.providerCredentialId, list);
  }
  const completionByCredential = new Map<string, typeof completionModels>();
  for (const m of completionModels) {
    const list = completionByCredential.get(m.providerCredentialId) ?? [];
    list.push(m);
    completionByCredential.set(m.providerCredentialId, list);
  }
  const rerankByCredential = new Map<string, typeof rerankModels>();
  for (const m of rerankModels) {
    const list = rerankByCredential.get(m.providerCredentialId) ?? [];
    list.push(m);
    rerankByCredential.set(m.providerCredentialId, list);
  }

  const transcriptionByCredential = new Map<string, typeof transcriptionModels>();
  for (const m of transcriptionModels) {
    const list = transcriptionByCredential.get(m.providerCredentialId) ?? [];
    list.push(m);
    transcriptionByCredential.set(m.providerCredentialId, list);
  }

  const credentialOptions = credentials.map((c) => ({ id: c.id, label: c.label, kind: c.kind }));

  return (
    <div>
      <PageHeader title={t("title")} subtitle={t("subtitle")} action={<NewCredentialDialog />} />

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
          {credentials.map((c) => {
            const provEmbeddings = embeddingByCredential.get(c.id) ?? [];
            const provCompletions = completionByCredential.get(c.id) ?? [];
            const provReranks = rerankByCredential.get(c.id) ?? [];
            const provTranscriptions = transcriptionByCredential.get(c.id) ?? [];
            // Only sections that actually have models are expanded by default;
            // empty sections start collapsed to reduce vertical noise.
            const defaultOpenSections = [
              provEmbeddings.length > 0 ? "embedding" : null,
              provCompletions.length > 0 ? "chat" : null,
              provReranks.length > 0 ? "rerank" : null,
              provTranscriptions.length > 0 ? "transcription" : null,
            ].filter((v): v is string => v !== null);
            return (
              <Card key={c.id} className="gap-0 py-0">
                <CardHeader className="border-border bg-surface-sunken relative flex flex-row items-center justify-between gap-3 rounded-t-xl border-b py-4">
                  <span
                    aria-hidden
                    className="bg-brand absolute top-3 bottom-3 left-0 w-[2px] rounded-full"
                  />
                  <div className="grid min-w-0 gap-1 pl-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[14px] font-medium tracking-[-0.005em]">{c.label}</span>
                      <Badge
                        variant="soft"
                        className="font-mono text-[10px] tracking-wide uppercase"
                      >
                        {c.kind}
                      </Badge>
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
                  <div className="flex items-center gap-2">
                    <NewModelDialog
                      credentials={credentialOptions}
                      defaultCredentialId={c.id}
                      triggerSize="sm"
                    />
                    <EditCredentialButton
                      id={c.id}
                      label={c.label}
                      kind={c.kind}
                      baseUrl={c.baseUrl}
                    />
                    <DeleteProviderButton
                      id={c.id}
                      label={c.label}
                      embeddingModelCount={provEmbeddings.length}
                      completionModelCount={provCompletions.length}
                      rerankModelCount={provReranks.length}
                      transcriptionModelCount={provTranscriptions.length}
                    />
                  </div>
                </CardHeader>
                <CardContent className="px-0 py-1">
                  <Accordion multiple defaultValue={defaultOpenSections}>
                    <AccordionItem value="embedding">
                      <AccordionTrigger className="text-muted-foreground px-4 text-[10px] font-medium tracking-wide uppercase">
                        <span className="flex items-center gap-1.5">
                          <ModelKindIcon kind="embedding" className="size-3.5" strokeWidth={1.5} />
                          {t("embeddingSectionTitle")}
                        </span>
                      </AccordionTrigger>
                      <AccordionContent className="pb-1">
                        {provEmbeddings.length === 0 ? (
                          <div className="text-muted-foreground px-4 py-6 text-center text-[12px]">
                            {t("embeddingSectionEmpty")}
                          </div>
                        ) : (
                          <Table>
                            <TableHeader>
                              <TableRow className="hover:bg-transparent">
                                <TableHead className="text-muted-foreground px-4 text-[11px] font-normal tracking-wide uppercase">
                                  {t("columns.model")}
                                </TableHead>
                                <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
                                  {t("columns.dim")}
                                </TableHead>
                                <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
                                  {t("columns.chunkOverlap")}
                                </TableHead>
                                <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
                                  {t("columns.prefixes")}
                                </TableHead>
                                <TableHead className="text-muted-foreground text-right text-[11px] font-normal tracking-wide uppercase">
                                  {t("columns.cost30d")}
                                </TableHead>
                                <TableHead className="text-muted-foreground w-10 pr-4 text-right text-[11px] font-normal tracking-wide uppercase">
                                  <span className="sr-only">{t("columns.actions")}</span>
                                </TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {provEmbeddings.map((m) => (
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
                                  }}
                                  credentials={credentialOptions}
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
                      </AccordionContent>
                    </AccordionItem>

                    <AccordionItem value="chat">
                      <AccordionTrigger className="text-muted-foreground px-4 text-[10px] font-medium tracking-wide uppercase">
                        <span className="flex items-center gap-1.5">
                          <ModelKindIcon kind="completion" className="size-3.5" strokeWidth={1.5} />
                          {t("chatSectionTitle")}
                        </span>
                      </AccordionTrigger>
                      <AccordionContent className="pb-1">
                        {provCompletions.length === 0 ? (
                          <div className="text-muted-foreground px-4 py-6 text-center text-[12px]">
                            {t("chatSectionEmpty")}
                          </div>
                        ) : (
                          <Table>
                            <TableHeader>
                              <TableRow className="hover:bg-transparent">
                                <TableHead className="text-muted-foreground px-4 text-[11px] font-normal tracking-wide uppercase">
                                  {t("columns.model")}
                                </TableHead>
                                <TableHead className="text-muted-foreground text-right text-[11px] font-normal tracking-wide uppercase">
                                  {t("columns.cost30d")}
                                </TableHead>
                                <TableHead className="text-muted-foreground w-10 pr-4 text-right text-[11px] font-normal tracking-wide uppercase">
                                  <span className="sr-only">{t("columns.actions")}</span>
                                </TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {provCompletions.map((m) => (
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
                                  usage={completionUsage.get(m.id) ?? { toolCount: 0 }}
                                  cost={modelCosts.get(m.id) ?? null}
                                />
                              ))}
                            </TableBody>
                          </Table>
                        )}
                      </AccordionContent>
                    </AccordionItem>

                    <AccordionItem value="rerank">
                      <AccordionTrigger className="text-muted-foreground px-4 text-[10px] font-medium tracking-wide uppercase">
                        <span className="flex items-center gap-1.5">
                          <ModelKindIcon kind="rerank" className="size-3.5" strokeWidth={1.5} />
                          {t("rerankSectionTitle")}
                        </span>
                      </AccordionTrigger>
                      <AccordionContent className="pb-1">
                        {provReranks.length === 0 ? (
                          <div className="text-muted-foreground px-4 py-6 text-center text-[12px]">
                            {t("rerankSectionEmpty")}
                          </div>
                        ) : (
                          <Table>
                            <TableHeader>
                              <TableRow className="hover:bg-transparent">
                                <TableHead className="text-muted-foreground px-4 text-[11px] font-normal tracking-wide uppercase">
                                  {t("columns.model")}
                                </TableHead>
                                <TableHead className="text-muted-foreground text-right text-[11px] font-normal tracking-wide uppercase">
                                  {t("columns.cost30d")}
                                </TableHead>
                                <TableHead className="text-muted-foreground w-10 pr-4 text-right text-[11px] font-normal tracking-wide uppercase">
                                  <span className="sr-only">{t("columns.actions")}</span>
                                </TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {provReranks.map((m) => (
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
                                  usage={rerankUsage.get(m.id) ?? { toolCount: 0 }}
                                  cost={modelCosts.get(m.id) ?? null}
                                />
                              ))}
                            </TableBody>
                          </Table>
                        )}
                      </AccordionContent>
                    </AccordionItem>

                    <AccordionItem value="transcription">
                      <AccordionTrigger className="text-muted-foreground px-4 text-[10px] font-medium tracking-wide uppercase">
                        <span className="flex items-center gap-1.5">
                          <ModelKindIcon
                            kind="transcription"
                            className="size-3.5"
                            strokeWidth={1.5}
                          />
                          {t("transcriptionSectionTitle")}
                        </span>
                      </AccordionTrigger>
                      <AccordionContent className="pb-1">
                        {provTranscriptions.length === 0 ? (
                          <div className="text-muted-foreground px-4 py-6 text-center text-[12px]">
                            {t("transcriptionSectionEmpty")}
                          </div>
                        ) : (
                          <Table>
                            <TableHeader>
                              <TableRow className="hover:bg-transparent">
                                <TableHead className="text-muted-foreground px-4 text-[11px] font-normal tracking-wide uppercase">
                                  {t("columns.model")}
                                </TableHead>
                                <TableHead className="text-muted-foreground text-right text-[11px] font-normal tracking-wide uppercase">
                                  {t("columns.cost30d")}
                                </TableHead>
                                <TableHead className="text-muted-foreground w-10 pr-4 text-right text-[11px] font-normal tracking-wide uppercase">
                                  <span className="sr-only">{t("columns.actions")}</span>
                                </TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {provTranscriptions.map((m) => (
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
                                  }}
                                  cost={modelCosts.get(m.id) ?? null}
                                  credentials={credentialOptions}
                                />
                              ))}
                            </TableBody>
                          </Table>
                        )}
                      </AccordionContent>
                    </AccordionItem>
                  </Accordion>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
