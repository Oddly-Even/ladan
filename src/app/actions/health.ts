"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import { isSurfacedQueue } from "@/lib/queue/health";
import { retryFailedQueueJobsCommand } from "@/lib/commands/health";

export async function retryFailedQueueJobsAction(queue: string) {
  if (!isSurfacedQueue(queue)) throw new Error(`unknown queue: ${queue}`);
  const res = await retryFailedQueueJobsCommand(await authzFromSession(), queue);
  revalidatePath("/");
  revalidatePath("/health");
  return res;
}
