import { listProviderCredentials } from "@/lib/providers/credentials";
import { listEmbeddingModels } from "@/lib/providers/embedding-models";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { NewCredentialDialog } from "./new-credential-dialog";
import { NewEmbeddingModelDialog } from "./new-embedding-model-dialog";

export const dynamic = "force-dynamic";

export default async function ProvidersPage() {
  const [credentials, models] = await Promise.all([
    listProviderCredentials(),
    listEmbeddingModels(),
  ]);

  return (
    <div className="grid gap-8">
      <header>
        <h1 className="text-2xl font-semibold">Providers &amp; embedding models</h1>
        <p className="text-muted-foreground text-sm">
          API keys are encrypted at rest with AES-256-GCM. Only the last 4 characters are kept
          in plaintext as a preview.
        </p>
      </header>

      <section className="grid gap-3">
        <div className="flex items-baseline justify-between">
          <h2 className="text-lg font-medium">Provider credentials</h2>
          <NewCredentialDialog />
        </div>
        {credentials.length === 0 ? (
          <Card>
            <CardContent className="text-muted-foreground py-10 text-center text-sm">
              No credentials yet. Add one for OpenAI, Anthropic, or any OpenAI-compatible endpoint
              (vLLM, Ollama, …).
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-2">
            {credentials.map((c) => (
              <Card key={c.id}>
                <CardHeader>
                  <CardTitle className="flex items-center justify-between text-base">
                    <span>{c.label}</span>
                    <Badge variant="secondary">{c.kind}</Badge>
                  </CardTitle>
                  <CardDescription className="font-mono text-xs">
                    key …{c.apiKeyPreview}
                    {c.baseUrl ? <span> · base {c.baseUrl}</span> : null}
                  </CardDescription>
                </CardHeader>
              </Card>
            ))}
          </div>
        )}
      </section>

      <Separator />

      <section className="grid gap-3">
        <div className="flex items-baseline justify-between">
          <h2 className="text-lg font-medium">Embedding models</h2>
          <NewEmbeddingModelDialog
            credentials={credentials.map((c) => ({ id: c.id, label: c.label, kind: c.kind }))}
          />
        </div>
        {models.length === 0 ? (
          <Card>
            <CardContent className="text-muted-foreground py-10 text-center text-sm">
              No embedding models yet. Register one — that's what a Collection pins to embed its
              chunks. The matching <code>chunk_embedding_{`{dim}`}</code> table is created on the
              first model with that dimension.
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-2">
            {models.map((m) => (
              <Card key={m.id}>
                <CardHeader>
                  <CardTitle className="text-base">{m.name}</CardTitle>
                  <CardDescription className="font-mono text-xs">
                    {m.modelName} · dim {m.dim}
                  </CardDescription>
                </CardHeader>
              </Card>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
