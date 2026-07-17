"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import {
  CompletionEndpointCreateSchema,
  CompletionEndpointUpdateSchema,
} from "@/lib/schemas/completion-endpoint";
import {
  createCompletionEndpointCommand,
  deleteCompletionEndpointCommand,
  listCompletionEndpointsCommand,
  updateCompletionEndpointCommand,
} from "@/lib/commands/completion-endpoints";
import { withServiceErrorTranslation } from "@/lib/services/error-i18n";

export async function listCompletionEndpointsAction() {
  return listCompletionEndpointsCommand(await authzFromSession());
}

export async function createCompletionEndpointAction(input: unknown) {
  const created = await createCompletionEndpointCommand(
    await authzFromSession(),
    CompletionEndpointCreateSchema.parse(input),
  );
  revalidatePath("/completion-endpoints");
  return created;
}

export async function updateCompletionEndpointAction(slug: string, input: unknown) {
  const updated = await withServiceErrorTranslation(async () =>
    updateCompletionEndpointCommand(
      await authzFromSession(),
      slug,
      CompletionEndpointUpdateSchema.parse(input),
    ),
  );
  revalidatePath("/completion-endpoints");
  return updated;
}

export async function deleteCompletionEndpointAction(slug: string) {
  const res = await withServiceErrorTranslation(async () =>
    deleteCompletionEndpointCommand(await authzFromSession(), slug),
  );
  revalidatePath("/completion-endpoints");
  return res;
}
