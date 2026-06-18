"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import { isSurfacedQueue } from "@/lib/queue/health";
import {
  cleanupOrphansCommand,
  enqueuePiiBackfillCommand,
  enqueuePiiRemaskCommand,
  rebuildVectorIndexCommand,
  retryFailedQueueJobsCommand,
} from "@/lib/commands/health";

export async function retryFailedQueueJobsAction(queue: string) {
  if (!isSurfacedQueue(queue)) throw new Error(`unknown queue: ${queue}`);
  const res = await retryFailedQueueJobsCommand(await authzFromSession(), queue);
  revalidatePath("/");
  revalidatePath("/systemstatus");
  return res;
}

export async function enqueuePiiRemaskAction() {
  const res = await enqueuePiiRemaskCommand(await authzFromSession());
  revalidatePath("/");
  return res;
}

export async function enqueuePiiBackfillAction() {
  const res = await enqueuePiiBackfillCommand(await authzFromSession());
  revalidatePath("/");
  return res;
}

export async function rebuildVectorIndexAction() {
  const res = await rebuildVectorIndexCommand(await authzFromSession());
  revalidatePath("/usage");
  return res;
}

export async function cleanupOrphansAction() {
  const res = await cleanupOrphansCommand(await authzFromSession());
  revalidatePath("/usage");
  return res;
}
