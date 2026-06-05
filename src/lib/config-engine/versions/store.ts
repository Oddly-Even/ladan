/**
 * Persistence for the versioned config document. Each `config_version` row holds
 * one `LadanConfigSpec`; at most one is `active` (enforced by the partial unique
 * index `config_version_one_active`). Drafts are mutable scratch; `markActive`
 * promotes a draft and supersedes the prior active in one transaction —
 * clear-then-set against the partial unique index, mirroring
 * `setEmbeddingModelDefault`.
 *
 * This layer is pure persistence: validation (`plan`) and convergence (`apply`)
 * live in the draft/promote commands. Secrets are never stored — the spec
 * carries SecretRef placeholders only.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, ne } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { configVersion } from "@/lib/db/schema";
import { LadanConfigSpecSchema, type LadanConfigSpec } from "../spec";
import { stableStringify } from "../resource-adapter";

export type ConfigVersionRow = typeof configVersion.$inferSelect;

export const EMPTY_SPEC: LadanConfigSpec = LadanConfigSpecSchema.parse({ version: 1 });

export function specContentHash(spec: unknown): string {
  return createHash("sha256").update(stableStringify(spec)).digest("hex");
}

export async function getActive(): Promise<ConfigVersionRow | null> {
  const [row] = await db
    .select()
    .from(configVersion)
    .where(eq(configVersion.status, "active"))
    .limit(1);
  return row ?? null;
}

export async function getVersion(id: string): Promise<ConfigVersionRow | null> {
  const [row] = await db.select().from(configVersion).where(eq(configVersion.id, id)).limit(1);
  return row ?? null;
}

export async function listVersions(): Promise<ConfigVersionRow[]> {
  return db.select().from(configVersion).orderBy(desc(configVersion.seq));
}

export async function createDraft(opts: {
  forkFromActive?: boolean;
  label?: string;
  createdBy?: string | null;
}): Promise<ConfigVersionRow> {
  const active = opts.forkFromActive ? await getActive() : null;
  const spec = active ? (active.spec as LadanConfigSpec) : EMPTY_SPEC;
  const [row] = await db
    .insert(configVersion)
    .values({
      status: "draft",
      spec,
      label: opts.label ?? "",
      contentHash: specContentHash(spec),
      parentId: active?.id ?? null,
      createdBy: opts.createdBy ?? null,
    })
    .returning();
  if (!row) throw new Error("config draft insert returned no row");
  return row;
}

/**
 * Persist a draft's spec. Accepts `unknown` because a draft may be saved while
 * structurally invalid (operators resolve issues iteratively); the jsonb column
 * stores it verbatim and `validateConfig` reports what's wrong. Only `draft`
 * rows are editable.
 */
export async function updateDraftSpec(id: string, spec: unknown): Promise<ConfigVersionRow> {
  const [row] = await db
    .update(configVersion)
    .set({
      spec: spec as LadanConfigSpec,
      contentHash: specContentHash(spec),
      updatedAt: new Date(),
    })
    .where(and(eq(configVersion.id, id), eq(configVersion.status, "draft")))
    .returning();
  if (!row) throw new Error(`config draft ${id} not found or not editable`);
  return row;
}

/**
 * Promote a draft to active: supersede the current active and flip this row in
 * one transaction. The partial unique index guarantees the window never shows
 * two active rows.
 */
export async function markActive(id: string): Promise<ConfigVersionRow> {
  return db.transaction(async (tx) => {
    await tx
      .update(configVersion)
      .set({ status: "superseded" })
      .where(and(eq(configVersion.status, "active"), ne(configVersion.id, id)));
    const [row] = await tx
      .update(configVersion)
      .set({ status: "active", activatedAt: new Date(), updatedAt: new Date() })
      .where(eq(configVersion.id, id))
      .returning();
    if (!row) throw new Error(`config version ${id} not found`);
    return row;
  });
}

/**
 * Record a new active version directly from a spec (no draft), superseding the
 * current active, in one transaction. For system write-backs that keep the
 * document in sync with a sanctioned out-of-band change (the model-migration
 * cutover) — the change already happened in the live tables, so this reflects
 * it into the document as a new version rather than going through promote/apply.
 */
export async function supersedeWithSpec(
  spec: LadanConfigSpec,
  label: string,
  createdBy: string | null,
): Promise<ConfigVersionRow> {
  return db.transaction(async (tx) => {
    const [prev] = await tx
      .select({ id: configVersion.id })
      .from(configVersion)
      .where(eq(configVersion.status, "active"))
      .limit(1);
    await tx
      .update(configVersion)
      .set({ status: "superseded" })
      .where(eq(configVersion.status, "active"));
    const [row] = await tx
      .insert(configVersion)
      .values({
        status: "active",
        spec,
        label,
        contentHash: specContentHash(spec),
        parentId: prev?.id ?? null,
        createdBy,
        activatedAt: new Date(),
      })
      .returning();
    if (!row) throw new Error("config write-back insert returned no row");
    return row;
  });
}

export async function discardDraft(id: string): Promise<{ found: boolean }> {
  const deleted = await db
    .delete(configVersion)
    .where(and(eq(configVersion.id, id), eq(configVersion.status, "draft")))
    .returning({ id: configVersion.id });
  return { found: deleted.length > 0 };
}
