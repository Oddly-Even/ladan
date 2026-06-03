"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import {
  createUnifiedServerCommand,
  CreateUnifiedInputSchema,
  updateUnifiedMembersCommand,
  UpdateUnifiedInputSchema,
} from "@/lib/commands/mcp-servers";

export async function createUnifiedServerAction(input: unknown) {
  const created = await createUnifiedServerCommand(
    await authzFromSession(),
    CreateUnifiedInputSchema.parse(input),
  );
  revalidatePath("/mcp-servers");
  revalidatePath(`/mcp-servers/${created.slug}`);
  return created;
}

export async function updateUnifiedMembersAction(slug: string, input: unknown) {
  const updated = await updateUnifiedMembersCommand(
    await authzFromSession(),
    slug,
    UpdateUnifiedInputSchema.parse(input),
  );
  revalidatePath("/mcp-servers");
  revalidatePath(`/mcp-servers/${slug}`);
  return updated;
}
