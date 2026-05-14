import { listCollections } from "@/lib/providers/collections";
import { listMcpServers, listToolsForMcpServer } from "@/lib/mcp/mcp-servers";
import { loadConfig } from "@/lib/config";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { Server } from "lucide-react";
import { NewMcpServerDialog } from "./new-mcp-server-dialog";
import { McpServerToolsPanel } from "./mcp-server-tools-panel";
import { McpServerActions } from "./mcp-server-actions";

export const dynamic = "force-dynamic";

export default async function McpServersPage() {
  const [servers, collections] = await Promise.all([listMcpServers(), listCollections()]);
  const baseUrl = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");

  // Eager-load tools so the page is one DB round-trip-per-server, not N.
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
            Each server is an independent endpoint with its own bearer token. Attach tools to
            expose Collections — Phase 1 ships <code className="font-mono">search_knowledge</code>;
            future kinds will include map-reduce over uploaded documents and MCP-to-MCP composition.
          </>
        }
        action={<NewMcpServerDialog />}
      />

      {servers.length === 0 ? (
        <EmptyState
          icon={<Server className="size-5" strokeWidth={1.5} />}
          title="No MCP servers yet"
          description="Create one to start exposing tools to AI agents over MCP."
          primaryAction={<NewMcpServerDialog />}
        />
      ) : (
        <div className="grid gap-4">
          {servers.map((s) => (
            <Card key={s.id} id={`server-${s.id}`}>
              <CardHeader>
                <CardTitle className="flex items-start justify-between gap-2">
                  <div className="grid gap-1">
                    <span>{s.name}</span>
                    <div className="flex flex-wrap items-center gap-2 text-xs font-normal">
                      <code className="text-muted-foreground font-mono">{s.slug}</code>
                      <Badge variant="outline" className="font-mono">token …{s.mcpTokenPreview}</Badge>
                    </div>
                  </div>
                  <McpServerActions
                    slug={s.slug}
                    name={s.name}
                    toolCount={(toolsByServer[s.id] ?? []).length}
                  />
                </CardTitle>
                <CardDescription className="font-mono text-xs">
                  {baseUrl}/mcp/{s.slug}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <McpServerToolsPanel
                  serverId={s.id}
                  initialTools={toolsByServer[s.id] ?? []}
                  collections={collections.map((c) => ({ id: c.id, slug: c.slug, name: c.name }))}
                />
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
