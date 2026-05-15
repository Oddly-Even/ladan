import { notFound } from "next/navigation";
import { listCollections } from "@/lib/providers/collections";
import { listEmbeddingModels } from "@/lib/providers/embedding-models";
import {
  listToolsForMcpServer,
  loadMcpServerBySlug,
} from "@/lib/mcp/mcp-servers";
import { getMcpTemplate } from "@/lib/mcp/templates";
import { loadConfig } from "@/lib/config";
import { PageHeader } from "@/components/ui/page-header";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { McpServerToolsPanel } from "../mcp-server-tools-panel";
import { McpServerActions } from "../mcp-server-actions";
import { BearerRevealBanner } from "./_components/bearer-reveal-banner";
import { AddSearchToolButton } from "./_components/search-tool-dialog";
import { TemplateConfigPanel } from "./_components/template-config-panel";
// Side-effect: register templates so getMcpTemplate resolves them.
import "@/mcp-templates";

export const dynamic = "force-dynamic";

export default async function McpServerDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;

  const server = await loadMcpServerBySlug(slug);
  if (!server) notFound();

  const [collectionRows, models] = await Promise.all([
    listCollections(),
    listEmbeddingModels(),
  ]);

  const baseUrl = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");
  const endpoint = `${baseUrl}/mcp/${server.slug}`;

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

  const isTemplateBacked = server.templateId !== null;
  const template = server.templateId ? getMcpTemplate(server.templateId) : null;

  // Tool surface preview for template-backed servers: call `materialize`
  // with the raw parameter values (slugs, not ids — pure function; display
  // info only, the actual materialization at /mcp/{slug} resolves to ids).
  const previewToolNames = template
    ? template.materialize(server.parameterValues ?? {}).map((t) => t.name ?? t.kind)
    : [];

  // Legacy/freeform path: load tool rows for the existing panel.
  const legacyTools = isTemplateBacked
    ? []
    : await listToolsForMcpServer(server.id);

  return (
    <div>
      <PageHeader
        backHref="/mcp-servers"
        backLabel="MCP servers"
        title={server.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px]">
            <span>{server.slug}</span>
            {server.templateId ? (
              <>
                <span aria-hidden>·</span>
                <Badge variant="soft" className="font-mono">
                  template: {server.templateId}
                </Badge>
              </>
            ) : null}
            <span aria-hidden>·</span>
            <Badge variant="outline" className="font-mono">
              token …{server.mcpTokenPreview}
            </Badge>
            <span aria-hidden>·</span>
            <span className="truncate">{endpoint}</span>
          </span>
        }
        action={
          <McpServerActions
            slug={server.slug}
            name={server.name}
            toolCount={
              isTemplateBacked ? previewToolNames.length : legacyTools.length
            }
          />
        }
      />

      <BearerRevealBanner slug={server.slug} endpoint={endpoint} />

      {isTemplateBacked ? (
        template ? (
          <div className="grid gap-8">
            <TemplateConfigPanel
              serverSlug={server.slug}
              template={{
                id: template.id,
                name: template.name,
                description: template.description,
                parameters: template.parameters,
              }}
              parameterValues={server.parameterValues ?? {}}
              collections={collections}
            />
            <section className="grid gap-3">
              <h2 className="text-base font-medium tracking-[-0.01em]">
                Tool surface
              </h2>
              <p className="text-[11px] text-muted-foreground">
                Materialized by the <code className="font-mono">{template.id}</code> template.
                Edit Configuration above to change.
              </p>
              <div className="flex flex-wrap gap-2">
                {previewToolNames.length === 0 ? (
                  <span className="text-[12px] italic text-muted-foreground">
                    No tools — check configuration is valid.
                  </span>
                ) : (
                  previewToolNames.map((name) => (
                    <Badge key={name} variant="outline" className="font-mono">
                      {name}
                    </Badge>
                  ))
                )}
              </div>
            </section>
          </div>
        ) : (
          <Card className="px-4 py-8 text-center text-[12px] text-destructive">
            Template <code className="font-mono">{server.templateId}</code> is not registered.
            The server cannot serve tools until the template is restored.
          </Card>
        )
      ) : (
        <section className="grid gap-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-medium tracking-[-0.01em]">
              Tools ({legacyTools.length})
            </h2>
            <AddSearchToolButton serverSlug={server.slug} collections={collections} />
          </div>
          <McpServerToolsPanel
            serverSlug={server.slug}
            tools={legacyTools.map((t) => ({
              id: t.id,
              toolKind: t.toolKind,
              toolName: t.toolName,
              description: t.description,
              config: t.config,
            }))}
            collections={collections}
          />
        </section>
      )}
    </div>
  );
}
