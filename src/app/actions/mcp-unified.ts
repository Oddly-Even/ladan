"use server";

import { revalidatePath } from "next/cache";
import { requireCan } from "@/lib/auth/authz";
import { z } from "@/lib/openapi/zod";
import { CollectionSlugSchema } from "@/lib/schemas/collection";
import { McpServerAuthSchema } from "@/lib/schemas/mcp-server";
import { withAudit } from "@/lib/audit/audited";
import {
  createUnifiedMcpServer,
  updateUnifiedMembers,
  loadMcpServerBySlug,
} from "@/lib/mcp/mcp-servers";

const MemberSchema = z.object({
  serverId: z.uuid(),
  prefix: z.string().regex(/^[a-z0-9_]{1,32}$/, "prefix must be a-z, 0-9 or _ (max 32 chars)"),
});

const DiscoveryConfigSchema = z.object({
  enabled: z.boolean(),
  pinned: z.array(z.string()).default([]),
});

const CreateUnifiedInputSchema = z.object({
  slug: CollectionSlugSchema,
  name: z.string().min(1).max(200),
  members: z.array(MemberSchema).min(1),
  discoveryConfig: DiscoveryConfigSchema.nullable().optional(),
  auth: McpServerAuthSchema.optional(),
});

export async function createUnifiedServerAction(input: unknown) {
  await requireCan("manage", "McpServer");
  const parsed = CreateUnifiedInputSchema.parse(input);
  return withAudit(
    {
      action: "admin.mcp_server.create",
      targetType: "mcp_server",
      resolveTargetId: (c) => c.id,
      params: { subtype: "unified", ...parsed },
    },
    async () => {
      const created = await createUnifiedMcpServer({
        slug: parsed.slug,
        name: parsed.name,
        members: parsed.members,
        discoveryConfig: parsed.discoveryConfig ?? null,
        auth: parsed.auth,
      });
      revalidatePath("/mcp-servers");
      revalidatePath(`/mcp-servers/${created.slug}`);
      return created;
    },
  );
}

const UpdateUnifiedInputSchema = z.object({
  members: z.array(MemberSchema).min(1),
  discoveryConfig: DiscoveryConfigSchema.nullable().optional(),
});

export async function updateUnifiedMembersAction(slug: string, input: unknown) {
  await requireCan("manage", "McpServer");
  const parsed = UpdateUnifiedInputSchema.parse(input);
  const server = await loadMcpServerBySlug(slug);
  if (!server) throw new Error(`mcp_server ${slug} not found`);
  return withAudit(
    {
      action: "admin.mcp_server.update",
      targetType: "mcp_server",
      targetId: server.id,
      params: { slug, subtype: "unified", ...parsed },
    },
    async () => {
      // `undefined` ⇒ leave discovery config untouched; `null` ⇒ clear it.
      const updated = await updateUnifiedMembers(
        slug,
        parsed.members,
        parsed.discoveryConfig === undefined ? undefined : parsed.discoveryConfig,
      );
      if (!updated) throw new Error(`mcp_server ${slug} not found`);
      revalidatePath("/mcp-servers");
      revalidatePath(`/mcp-servers/${slug}`);
      return updated;
    },
  );
}
