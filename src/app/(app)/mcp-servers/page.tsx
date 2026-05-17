import Link from "next/link";
import { ArrowRight, Server } from "lucide-react";
import { listMcpServers, listToolsForMcpServer } from "@/lib/mcp/mcp-servers";
import { listCollections } from "@/lib/providers/collections";
import { listEmbeddingModels } from "@/lib/providers/embedding-models";
import { listCompletionModels } from "@/lib/providers/completion-models";
import { listTemplatesAction } from "@/app/actions/mcp-templates";
import { loadConfig } from "@/lib/config";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { NewMcpServerDialog } from "./new-mcp-server-dialog";
import { McpServerActions } from "./mcp-server-actions";

export const dynamic = "force-dynamic";

const SUMMARY_MAX_CHARS = 40;

export default async function McpServersPage() {
  const [servers, templates, collectionRows, models, completionModels] = await Promise.all([
    listMcpServers(),
    listTemplatesAction(),
    listCollections(),
    listEmbeddingModels(),
    listCompletionModels(),
  ]);
  const baseUrl = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");

  // Resolve Collections with their embedding-model metadata so the template
  // picker's multi-select can enforce the same-model invariant client-side.
  const modelById = new Map(models.map((m) => [m.id, m]));
  const collections = collectionRows.map((c) => {
    const m = modelById.get(c.embeddingModelId);
    return {
      id: c.id,
      slug: c.slug,
      name: c.name,
      embeddingModelId: c.embeddingModelId,
      modelName: m?.modelName ?? "(unknown)",
      dim: m?.dim ?? 0,
    };
  });

  const completionModelOptions = completionModels.map((m) => ({
    id: m.id,
    name: m.name,
    modelName: m.modelName,
    providerCredentialId: m.providerCredentialId,
  }));

  const embeddingModelOptions = models.map((m) => ({
    id: m.id,
    name: m.name,
    modelName: m.modelName,
    dim: m.dim,
    providerCredentialId: m.providerCredentialId,
  }));

  // Tool counts + a short summary string per server. Single DB round-trip
  // per server is acceptable — once `listMcpServers` returns counts via a
  // grouped join we can drop this loop.
  const toolsByServer: Record<string, Awaited<ReturnType<typeof listToolsForMcpServer>>> = {};
  await Promise.all(
    servers.map(async (s) => {
      toolsByServer[s.id] = await listToolsForMcpServer(s.id);
    }),
  );

  return (
    <div>
      <PageHeader
        title="MCP servers"
        subtitle={
          <>
            Each server is an independent endpoint with its own bearer token. Click into a server to
            attach Collections and manage its tools.
          </>
        }
        action={
          <NewMcpServerDialog
            templates={templates}
            collections={collections}
            completionModels={completionModelOptions}
            embeddingModels={embeddingModelOptions}
          />
        }
      />

      {servers.length === 0 ? (
        <EmptyState
          icon={<Server className="size-5" strokeWidth={1.5} />}
          title="No MCP servers yet"
          description="Create one to start exposing tools to AI agents over MCP."
          primaryAction={
            <NewMcpServerDialog
              templates={templates}
              collections={collections}
              completionModels={completionModelOptions}
              embeddingModels={embeddingModelOptions}
            />
          }
        />
      ) : (
        <div className="grid gap-3">
          {servers.map((s) => {
            const tools = toolsByServer[s.id] ?? [];
            const toolNames = tools.map((t) => t.toolName).join(", ");
            const summary =
              toolNames.length <= SUMMARY_MAX_CHARS
                ? toolNames
                : `${toolNames.slice(0, SUMMARY_MAX_CHARS - 1)}…`;
            return (
              <Card key={s.id} className="px-5 py-4">
                <div className="grid gap-2">
                  <div className="flex items-start justify-between gap-2">
                    <Link
                      href={`/mcp-servers/${s.slug}`}
                      className="group/title min-w-0 flex-1 outline-none"
                    >
                      <div className="text-foreground group-hover/title:text-foreground flex items-center gap-2 transition-colors">
                        <span className="font-medium tracking-[-0.005em]">{s.name}</span>
                        {s.templateId ? (
                          <Badge variant="soft" className="font-mono text-[10px]">
                            {s.templateId}
                          </Badge>
                        ) : null}
                        <ArrowRight
                          aria-hidden
                          className="text-muted-foreground size-4 opacity-0 transition-opacity duration-150 group-hover/title:opacity-100"
                          strokeWidth={1.75}
                        />
                      </div>
                    </Link>
                    <McpServerActions slug={s.slug} name={s.name} toolCount={tools.length} />
                  </div>
                  <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px]">
                    <span>{s.slug}</span>
                    <span aria-hidden>·</span>
                    <Badge variant="outline" className="font-mono">
                      token …{s.mcpTokenPreview}
                    </Badge>
                    <span aria-hidden>·</span>
                    <span className="truncate">
                      {baseUrl}/mcp/{s.slug}
                    </span>
                  </div>
                  <div className="text-muted-foreground flex items-center justify-between gap-2 text-[12px]">
                    <span>
                      {tools.length === 0 ? (
                        <span className="italic">No tools attached</span>
                      ) : (
                        <>
                          {tools.length} {tools.length === 1 ? "tool" : "tools"}
                          {summary ? (
                            <>
                              {" · "}
                              <span className="font-mono">{summary}</span>
                            </>
                          ) : null}
                        </>
                      )}
                    </span>
                    <Link
                      href={`/mcp-servers/${s.slug}`}
                      className="text-foreground hover:text-brand inline-flex items-center gap-1 transition-colors"
                    >
                      Manage
                      <ArrowRight className="size-3" aria-hidden />
                    </Link>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
