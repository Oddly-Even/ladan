"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/auth/session";
import { z } from "@/lib/openapi/zod";
import { CollectionSlugSchema } from "@/lib/schemas/collection";
import { buildParameterSchema, getMcpTemplate, listMcpTemplates } from "@/lib/mcp/templates";
import type { McpTemplate, McpTemplateParameter } from "@/lib/mcp/templates";
import {
  createMcpServerFromTemplate,
  loadMcpServerBySlug,
  updateMcpServerParameters,
} from "@/lib/mcp/mcp-servers";
import { McpServerAuthSchema } from "@/lib/schemas/mcp-server";
// Side-effect: register templates so listMcpTemplates returns them.
import "@/mcp-templates";

export type TemplateForUi = {
  id: string;
  name: string;
  description: string;
  parameters: Record<string, McpTemplateParameter>;
};

function toUi(t: McpTemplate): TemplateForUi {
  return {
    id: t.id,
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  };
}

export async function listTemplatesAction(): Promise<TemplateForUi[]> {
  await requireSession();
  return listMcpTemplates().map(toUi);
}

const CreateInputSchema = z.object({
  slug: CollectionSlugSchema,
  name: z.string().min(1).max(200),
  templateId: z.string().min(1),
  parameterValues: z.record(z.string(), z.unknown()),
  auth: McpServerAuthSchema.optional(),
});

export async function createServerFromTemplateAction(input: unknown) {
  await requireSession();
  const parsed = CreateInputSchema.parse(input);
  const template = getMcpTemplate(parsed.templateId);
  if (!template) throw new Error(`unknown template id: ${parsed.templateId}`);

  // Re-validate parameter values against the template's own schema (the
  // generic Zod above only enforces shape; this enforces semantics).
  const paramSchema = buildParameterSchema(template);
  const validatedParams = paramSchema.parse(parsed.parameterValues);

  const created = await createMcpServerFromTemplate({
    slug: parsed.slug,
    name: parsed.name,
    templateId: parsed.templateId,
    parameterValues: validatedParams,
    auth: parsed.auth,
  });
  revalidatePath("/mcp-servers");
  revalidatePath(`/mcp-servers/${created.slug}`);
  return created;
}

const UpdateInputSchema = z.object({
  parameterValues: z.record(z.string(), z.unknown()),
});

export async function updateServerParametersAction(slug: string, input: unknown) {
  await requireSession();
  const parsed = UpdateInputSchema.parse(input);
  const server = await loadMcpServerBySlug(slug);
  if (!server) throw new Error(`mcp_server ${slug} not found`);
  if (!server.templateId) {
    throw new Error(
      `cannot update parameters: mcp_server ${slug} is not template-backed (legacy/freeform server)`,
    );
  }
  const template = getMcpTemplate(server.templateId);
  if (!template) throw new Error(`template ${server.templateId} not registered`);
  const validated = buildParameterSchema(template).parse(parsed.parameterValues);
  const updated = await updateMcpServerParameters(slug, validated);
  if (!updated) throw new Error(`mcp_server ${slug} not found`);
  revalidatePath("/mcp-servers");
  revalidatePath(`/mcp-servers/${slug}`);
  return updated;
}
