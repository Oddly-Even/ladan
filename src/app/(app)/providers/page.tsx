import { KeyRound } from "lucide-react";
import { listProviderCredentials } from "@/lib/providers/credentials";
import { listEmbeddingModelUsage, listEmbeddingModels } from "@/lib/providers/embedding-models";
import { listCompletionModelUsage, listCompletionModels } from "@/lib/providers/completion-models";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NewCredentialDialog } from "./new-credential-dialog";
import { NewEmbeddingModelDialog } from "./new-embedding-model-dialog";
import { NewCompletionModelDialog } from "./new-completion-model-dialog";
import { ModelRow } from "./model-row";
import { CompletionModelRow } from "./completion-model-row";
import { DeleteProviderButton } from "./delete-provider-button";

export const dynamic = "force-dynamic";

export default async function ProvidersPage() {
  const [credentials, embeddingModels, completionModels, embeddingUsage, completionUsage] =
    await Promise.all([
      listProviderCredentials(),
      listEmbeddingModels(),
      listCompletionModels(),
      listEmbeddingModelUsage(),
      listCompletionModelUsage(),
    ]);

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

  const credentialOptions = credentials.map((c) => ({ id: c.id, label: c.label, kind: c.kind }));

  return (
    <div>
      <PageHeader
        title="Providers, embedding & chat models"
        subtitle="API keys are encrypted at rest with AES-256-GCM. Each provider can host any number of embedding models (used by Collections) and chat models (used by file-workbench's qa & summarize)."
        action={<NewCredentialDialog />}
      />

      {credentials.length === 0 ? (
        <EmptyState
          icon={<KeyRound className="size-5" strokeWidth={1.5} />}
          title="No provider credentials yet"
          description="Add one for OpenAI, Anthropic, or any OpenAI-compatible endpoint (vLLM, Ollama, …). Models are registered under a credential."
          primaryAction={<NewCredentialDialog />}
        />
      ) : (
        <div className="grid gap-5">
          {credentials.map((c) => {
            const provEmbeddings = embeddingByCredential.get(c.id) ?? [];
            const provCompletions = completionByCredential.get(c.id) ?? [];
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
                      <span>key …{c.apiKeyPreview}</span>
                      {c.baseUrl ? (
                        <>
                          <span aria-hidden>·</span>
                          <span className="truncate">base {c.baseUrl}</span>
                        </>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <NewEmbeddingModelDialog
                      credentials={credentialOptions}
                      defaultCredentialId={c.id}
                      triggerSize="sm"
                    />
                    <NewCompletionModelDialog
                      credentials={credentialOptions}
                      defaultCredentialId={c.id}
                      triggerSize="sm"
                    />
                    <DeleteProviderButton
                      id={c.id}
                      label={c.label}
                      embeddingModelCount={provEmbeddings.length}
                      completionModelCount={provCompletions.length}
                    />
                  </div>
                </CardHeader>
                <CardContent className="grid gap-3 px-0 py-3">
                  <ModelSection
                    title="Embedding models"
                    emptyMessage="No embedding models registered under this provider yet."
                  >
                    {provEmbeddings.length === 0 ? null : (
                      <Table>
                        <TableHeader>
                          <TableRow className="hover:bg-transparent">
                            <TableHead className="text-muted-foreground px-4 text-[11px] font-normal tracking-wide uppercase">
                              Display name
                            </TableHead>
                            <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
                              Wire model id
                            </TableHead>
                            <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
                              Dim
                            </TableHead>
                            <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
                              Chunk · overlap
                            </TableHead>
                            <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
                              Prefixes
                            </TableHead>
                            <TableHead className="text-muted-foreground pr-4 text-right text-[11px] font-normal tracking-wide uppercase">
                              Actions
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
                              }}
                              usage={
                                embeddingUsage.get(m.id) ?? {
                                  collectionCount: 0,
                                  uploadedFileCount: 0,
                                  toolCount: 0,
                                }
                              }
                            />
                          ))}
                        </TableBody>
                      </Table>
                    )}
                  </ModelSection>

                  <ModelSection
                    title="Chat models"
                    emptyMessage="No chat models registered under this provider yet."
                  >
                    {provCompletions.length === 0 ? null : (
                      <Table>
                        <TableHeader>
                          <TableRow className="hover:bg-transparent">
                            <TableHead className="text-muted-foreground px-4 text-[11px] font-normal tracking-wide uppercase">
                              Display name
                            </TableHead>
                            <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
                              Wire model id
                            </TableHead>
                            <TableHead className="text-muted-foreground pr-4 text-right text-[11px] font-normal tracking-wide uppercase">
                              Actions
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
                              }}
                              usage={completionUsage.get(m.id) ?? { toolCount: 0 }}
                            />
                          ))}
                        </TableBody>
                      </Table>
                    )}
                  </ModelSection>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ModelSection({
  title,
  emptyMessage,
  children,
}: {
  title: string;
  emptyMessage: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="text-muted-foreground px-4 pb-1 text-[10px] font-medium tracking-wide uppercase">
        {title}
      </div>
      {children ?? (
        <div className="text-muted-foreground px-4 py-6 text-center text-[12px]">
          {emptyMessage}
        </div>
      )}
    </div>
  );
}
