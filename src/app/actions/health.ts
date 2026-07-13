"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import { isSurfacedQueue, type FailedJobRow, type StuckJobRow } from "@/lib/queue/health";
import {
  cleanupOrphansCommand,
  enqueuePiiBackfillCommand,
  enqueuePiiRemaskCommand,
  loadFailedJobsCommand,
  loadStuckJobsCommand,
  promoteDelayedJobCommand,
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

/** Run one stuck retry-backoff job now (Systemstatus "Kör nu"). */
export async function promoteDelayedJobAction(queue: string, jobId: string) {
  if (!isSurfacedQueue(queue)) throw new Error(`unknown queue: ${queue}`);
  const res = await promoteDelayedJobCommand(await authzFromSession(), queue, jobId);
  revalidatePath("/");
  revalidatePath("/systemstatus");
  return res;
}

/**
 * Read-only: everything a "kör om" would touch — Morgonbriefen's confirm
 * dialog lists these before the operator commits to the batch.
 */
export async function listRetryableJobsAction(): Promise<{
  failed: FailedJobRow[];
  stuck: StuckJobRow[];
}> {
  const authz = await authzFromSession();
  const [failed, stuck] = await Promise.all([
    loadFailedJobsCommand(authz),
    loadStuckJobsCommand(authz),
  ]);
  return { failed, stuck };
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
