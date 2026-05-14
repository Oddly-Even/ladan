import { listCollections } from "@/lib/providers/collections";
import { listMcpServers, listToolsForMcpServer } from "@/lib/mcp/mcp-servers";
import { loadConfig } from "@/lib/config";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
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
    <div className="grid gap-6">
      <header className="flex items-baseline justify-between">
        <div>
          <h1 className="text-2xl font-semibold">MCP servers</h1>
          <p className="text-muted-foreground text-sm">
            Each MCP server is an independent endpoint with its own bearer token. Attach tools
            to it — Phase 1 ships <code>search_knowledge</code>, future kinds will include
            map-reduce over uploaded documents and MCP-to-MCP composition.
          </p>
        </div>
        <NewMcpServerDialog />
      </header>

      {servers.length === 0 ? (
        <Card>
          <CardContent className="text-muted-foreground py-12 text-center text-sm">
            No MCP servers yet. Create one to start exposing tools.
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4">
          {servers.map((s) => (
            <Card key={s.id}>
              <CardHeader>
                <CardTitle className="flex items-start justify-between gap-2">
                  <div className="grid gap-1">
                    <span>{s.name}</span>
                    <div className="flex flex-wrap items-center gap-2 text-xs font-normal">
                      <code className="text-muted-foreground font-mono">{s.slug}</code>
                      <Badge variant="secondary">token …{s.mcpTokenPreview}</Badge>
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
