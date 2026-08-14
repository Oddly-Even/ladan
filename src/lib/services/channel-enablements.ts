/**
 * Persistence for a managed channel's enablement rows — the reach list under
 * one registration (see `channel_enablement` in the schema). The provisioner
 * records `ladan` rows as it enables surfaces; the upstream probe keeps
 * `wired` current; the sweep reconciles `discovered` rows; the operator's
 * approval promotes `discovered` → `adopted`.
 */
import { and, asc, eq, inArray } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  channelEnablement,
  type ChannelEnablementKind,
  type ChannelEnablementOrigin,
} from "@/lib/db/schema";

export type ChannelEnablementRow = typeof channelEnablement.$inferSelect;

export async function listEnablements(channelId: string): Promise<ChannelEnablementRow[]> {
  return db
    .select()
    .from(channelEnablement)
    .where(eq(channelEnablement.channelId, channelId))
    .orderBy(asc(channelEnablement.createdAt));
}

export async function listEnablementsForChannels(
  channelIds: string[],
): Promise<Map<string, ChannelEnablementRow[]>> {
  if (channelIds.length === 0) return new Map();
  const rows = await db
    .select()
    .from(channelEnablement)
    .where(inArray(channelEnablement.channelId, channelIds))
    .orderBy(asc(channelEnablement.createdAt));
  const byChannel = new Map<string, ChannelEnablementRow[]>();
  for (const row of rows) {
    const list = byChannel.get(row.channelId) ?? [];
    list.push(row);
    byChannel.set(row.channelId, list);
  }
  return byChannel;
}

/**
 * Record (or refresh) one enablement. Upsert on (channel, kind, ref): a
 * re-provision refreshes the display name and wiring without duplicating the
 * row, and never demotes an origin — re-enabling an adopted surface from
 * Ladan's own flow keeps the operator's acknowledgment history.
 */
export async function upsertEnablement(input: {
  channelId: string;
  kind: ChannelEnablementKind;
  targetRef: string;
  name?: string | null;
  parentRef?: string | null;
  created?: boolean;
  origin?: ChannelEnablementOrigin;
  wired?: boolean;
  acknowledgedAt?: Date | null;
  acknowledgedBy?: string | null;
}): Promise<ChannelEnablementRow> {
  const [row] = await db
    .insert(channelEnablement)
    .values({
      channelId: input.channelId,
      kind: input.kind,
      targetRef: input.targetRef,
      name: input.name ?? null,
      parentRef: input.parentRef ?? null,
      created: input.created ?? false,
      origin: input.origin ?? "ladan",
      wired: input.wired ?? true,
      acknowledgedAt: input.acknowledgedAt ?? null,
      acknowledgedBy: input.acknowledgedBy ?? null,
    })
    .onConflictDoUpdate({
      target: [channelEnablement.channelId, channelEnablement.kind, channelEnablement.targetRef],
      set: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.parentRef !== undefined ? { parentRef: input.parentRef } : {}),
        ...(input.wired !== undefined ? { wired: input.wired } : {}),
        // created is sticky true: a re-provision binds "existing", but
        // teardown parity still wants to know Ladan created the object once.
        ...(input.created ? { created: true } : {}),
        ...(input.acknowledgedAt !== undefined ? { acknowledgedAt: input.acknowledgedAt } : {}),
        ...(input.acknowledgedBy !== undefined ? { acknowledgedBy: input.acknowledgedBy } : {}),
      },
    })
    .returning();
  if (!row) throw new Error("channel_enablement upsert returned no row");
  return row;
}

/** Flip one row's wiring flag (the probe's per-row verdict). */
export async function setEnablementWired(id: string, wired: boolean): Promise<void> {
  await db.update(channelEnablement).set({ wired }).where(eq(channelEnablement.id, id));
}

/** Promote a discovered row to adopted — the operator's approval. */
export async function adoptEnablement(
  id: string,
  acknowledgedBy: string,
): Promise<ChannelEnablementRow | null> {
  const [row] = await db
    .update(channelEnablement)
    .set({ origin: "adopted", acknowledgedAt: new Date(), acknowledgedBy })
    .where(and(eq(channelEnablement.id, id), eq(channelEnablement.origin, "discovered")))
    .returning();
  return row ?? null;
}

export async function removeEnablement(id: string): Promise<void> {
  await db.delete(channelEnablement).where(eq(channelEnablement.id, id));
}

export async function removeEnablementsForChannel(channelId: string): Promise<void> {
  await db.delete(channelEnablement).where(eq(channelEnablement.channelId, channelId));
}
