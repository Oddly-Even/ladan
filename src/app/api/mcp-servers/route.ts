/**
 * MCP-server REST surface for admin callers (upstream integrations or CLI):
 *  - `GET` lists every MCP server in this deployment (no bearer plaintext)
 *  - `POST` provisions a new template-backed server (notably
 *    `file-workbench`; the paired `knowledge` server is auto-spawned via
 *    `POST /api/collections`).
 *
 * Operator UI uses server actions in `src/app/actions/mcp-servers.ts`
 * instead; both code paths funnel through `provisionMcpFromTemplate` so
 * validation + audit semantics stay consistent.
 */
import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { withAudit } from "@/lib/audit/audited";
import { McpServerFromTemplateCreateSchema } from "@/lib/schemas/mcp-server";
import { listMcpServers } from "@/lib/mcp/mcp-servers";
import { provisionMcpFromTemplate } from "@/lib/mcp/provisioning";

export const dynamic = "force-dynamic";

export async function GET(_request: Request) {
  const { denied } = await requireCanApi("manage", "McpServer");
  if (denied) return denied;

  const items = await listMcpServers();
  return NextResponse.json({ items });
}

export async function POST(request: Request) {
  const { denied } = await requireCanApi("manage", "McpServer");
  if (denied) return denied;

  const parsed = McpServerFromTemplateCreateSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "validation", issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const created = await withAudit(
      {
        action: "admin.mcp_server.create",
        targetType: "mcp_server",
        params: {
          slug: parsed.data.slug,
          templateId: parsed.data.templateId,
        },
      },
      async () => provisionMcpFromTemplate({ ...parsed.data, externallyManaged: true }),
    );
    return NextResponse.json(created, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (
      typeof err === "object" &&
      err &&
      "code" in err &&
      (err as { code: string }).code === "23505"
    ) {
      return NextResponse.json({ error: "slug already taken" }, { status: 409 });
    }
    if (message.startsWith("unknown template")) {
      return NextResponse.json({ error: message }, { status: 400 });
    }
    if (message.startsWith("invalid parameterValues")) {
      return NextResponse.json({ error: message }, { status: 400 });
    }
    throw err;
  }
}
