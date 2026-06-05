/**
 * The minimal, serializable per-tool summary the tool-flow modal needs. The MCP
 * server detail page builds its tool surface through several branches, each with
 * its own richer per-tool shape (gateway tools, template preview tools,
 * capability views, legacy rows). `toFlowTool` narrows any of them to this common
 * shape so a single `<ToolFlowProvider>` can drive the modal for every branch.
 */
import type { ToolParamMeta } from "@/lib/mcp/tools/tool-metadata";

export type FlowToolSummary = {
  name: string;
  kind: string;
  title: string;
  description: string | null;
  params: ToolParamMeta[];
};

export function toFlowTool(t: {
  name: string;
  kind: string;
  title: string;
  description?: string | null;
  params?: ToolParamMeta[];
}): FlowToolSummary {
  return {
    name: t.name,
    kind: t.kind,
    title: t.title,
    description: t.description ?? null,
    params: t.params ?? [],
  };
}
