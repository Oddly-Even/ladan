import { notFound } from "next/navigation";
import { listCollections } from "@/lib/providers/collections";
import { listEmbeddingModels } from "@/lib/providers/embedding-models";
import {
  listToolsForMcpServer,
  loadMcpServerBySlug,
} from "@/lib/mcp/mcp-servers";
import { loadConfig } from "@/lib/config";
import { PageHeader } from "@/components/ui/page-header";
import { Badge } from "@/components/ui/badge";
import { McpServerToolsPanel } from "../mcp-server-tools-panel";
import { McpServerActions } from "../mcp-server-actions";
import { BearerRevealBanner } from "./_components/bearer-reveal-banner";
import { AddSearchToolButton } from "./_components/search-tool-dialog";

export const dynamic = "force-dynamic";

export default async function McpServerDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;

  const server = await loadMcpServerBySlug(slug);
  if (!server) notFound();

  const [tools, collectionRows, models] = await Promise.all([
    listToolsForMcpServer(server.id),
    listCollections(),
    listEmbeddingModels(),
  ]);

  const baseUrl = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");
  const endpoint = `${baseUrl}/mcp/${server.slug}`;

  // Resolve the embedding-model metadata each Collection points at so the
  // multi-select dialog can render compatibility hints inline (and so the
  // tools panel can show "model · dim" beside each attached Collection).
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

  return (
    <div>
      <PageHeader
        backHref="/mcp-servers"
        backLabel="MCP servers"
        title={server.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px]">
            <span>{server.slug}</span>
            <span aria-hidden>·</span>
            <Badge variant="outline" className="font-mono">
              token …{server.mcpTokenPreview}
            </Badge>
            <span aria-hidden>·</span>
            <span className="truncate">{endpoint}</span>
          </span>
        }
        action={
          <McpServerActions slug={server.slug} name={server.name} toolCount={tools.length} />
        }
      />

      <BearerRevealBanner slug={server.slug} endpoint={endpoint} />

      <section className="grid gap-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-medium tracking-[-0.01em]">
            Tools ({tools.length})
          </h2>
          <AddSearchToolButton serverSlug={server.slug} collections={collections} />
        </div>
        <McpServerToolsPanel
          serverSlug={server.slug}
          tools={tools.map((t) => ({
            id: t.id,
            toolKind: t.toolKind,
            toolName: t.toolName,
            description: t.description,
            config: t.config,
          }))}
          collections={collections}
        />
      </section>
    </div>
  );
}
