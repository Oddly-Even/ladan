import { KeyRound } from "lucide-react";
import { listProviderCredentials } from "@/lib/providers/credentials";
import { listEmbeddingModels } from "@/lib/providers/embedding-models";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NewCredentialDialog } from "./new-credential-dialog";
import { NewEmbeddingModelDialog } from "./new-embedding-model-dialog";
import { ModelRow } from "./model-row";

export const dynamic = "force-dynamic";

export default async function ProvidersPage() {
  const [credentials, models] = await Promise.all([
    listProviderCredentials(),
    listEmbeddingModels(),
  ]);

  const modelsByCredential = new Map<string, typeof models>();
  for (const m of models) {
    const list = modelsByCredential.get(m.providerCredentialId) ?? [];
    list.push(m);
    modelsByCredential.set(m.providerCredentialId, list);
  }

  const credentialOptions = credentials.map((c) => ({ id: c.id, label: c.label, kind: c.kind }));

  return (
    <div>
      <PageHeader
        title="Providers & embedding models"
        subtitle="API keys are encrypted at rest with AES-256-GCM. Only the last 4 characters are kept in plaintext as a preview. Embedding models belong to a provider — each one creates or shares a chunk_embedding_{dim} table on first use."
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
            const provModels = modelsByCredential.get(c.id) ?? [];
            return (
              <Card key={c.id} className="gap-0 py-0">
                {/*
                  Provider header sits on a slightly sunken surface so it
                  reads as a "container header" distinct from the model
                  rows below. A 2px brand-color stripe on the left edge
                  pins the visual identity of the provider band.
                */}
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
                  <NewEmbeddingModelDialog
                    credentials={credentialOptions}
                    defaultCredentialId={c.id}
                    triggerSize="sm"
                  />
                </CardHeader>
                <CardContent className="px-0">
                  {provModels.length === 0 ? (
                    <div className="text-muted-foreground px-4 py-8 text-center text-[12px]">
                      No embedding models registered under this provider yet.
                    </div>
                  ) : (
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
                          <TableHead className="text-muted-foreground pr-4 text-right text-[11px] font-normal tracking-wide uppercase">
                            Prefixes
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {provModels.map((m) => (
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
                            }}
                          />
                        ))}
                      </TableBody>
                    </Table>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
