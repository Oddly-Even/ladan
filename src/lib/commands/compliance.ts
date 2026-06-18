/**
 * Compliance commands — the transport-agnostic controller for the PII
 * register and the safe list, shared by the /compliance pages' server actions
 * and the management MCP ops. Reads are gated on `read Source` like the
 * existing PII inventory (`listDocumentsWithPiiCommand`); safe-list mutations
 * require `manage Source` (admin-only): a safe value changes masking and
 * flagging deployment-wide, like the PII_MASK_KINDS setting itself.
 */
import { z } from "zod";
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import { PII_KINDS } from "@/lib/pii/kinds";
import { canonicalizePiiValue } from "@/lib/pii/scan";
import { listDocumentsForPiiValue, listPiiIdentifiers } from "@/lib/pii/register";
import {
  deletePiiSafeValue,
  insertPiiSafeValue,
  listPiiSafeValues,
  resyncDocumentsForSafeValue,
} from "@/lib/pii/safe-list";
import { actorFields } from "./audit";
import { PageShape } from "./pagination";

export const ListPiiIdentifiersShape = {
  kind: z.enum(PII_KINDS).optional().describe("Restrict to one identifier kind."),
  search: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("Case-insensitive substring filter on the identifier value."),
  ...PageShape,
};
export const ListPiiIdentifiersSchema = z.object(ListPiiIdentifiersShape);
export type ListPiiIdentifiersInput = z.infer<typeof ListPiiIdentifiersSchema>;

/** The register: distinct identifiers across the corpus + safe status. */
export function listPiiIdentifiersCommand(
  authz: AuthzContext,
  input: ListPiiIdentifiersInput = {},
) {
  authz.require("read", "Source");
  return listPiiIdentifiers(input);
}

export const ListPiiIdentifierDocumentsShape = {
  kind: z.enum(PII_KINDS).describe("Identifier kind."),
  value: z
    .string()
    .min(1)
    .max(320)
    .describe("The identifier, in any standard spelling — canonicalized before lookup."),
  ...PageShape,
};
export const ListPiiIdentifierDocumentsSchema = z.object(ListPiiIdentifierDocumentsShape);
export type ListPiiIdentifierDocumentsInput = z.infer<typeof ListPiiIdentifierDocumentsSchema>;

/** Drill-down: every document whose scan matched one identifier. */
export function listPiiIdentifierDocumentsCommand(
  authz: AuthzContext,
  input: ListPiiIdentifierDocumentsInput,
) {
  authz.require("read", "Source");
  const value = canonicalizePiiValue(input.kind, input.value);
  if (!value) throw new Error(`not a valid ${input.kind}: ${input.value}`);
  return listDocumentsForPiiValue(input.kind, value, { limit: input.limit, offset: input.offset });
}

export function listPiiSafeValuesCommand(authz: AuthzContext) {
  authz.require("read", "Source");
  return listPiiSafeValues();
}

export const AddPiiSafeValueShape = {
  kind: z.enum(PII_KINDS).describe("Identifier kind."),
  value: z
    .string()
    .min(1)
    .max(320)
    .describe(
      "The identifier to vet as safe (a shared mailbox, a documentation example number). Any standard spelling — canonicalized before storage.",
    ),
  comment: z
    .string()
    .max(500)
    .optional()
    .describe("Why the value is safe — shown next to it in the operator UI."),
};
export const AddPiiSafeValueSchema = z.object(AddPiiSafeValueShape);
export type AddPiiSafeValueInput = z.infer<typeof AddPiiSafeValueSchema>;

/**
 * Vet one identifier as safe: it stops counting toward `pii_counts` and
 * `maskPii` leaves it readable. Already-ingested documents containing it are
 * resynced via the pii-remask pass (idempotent re-add updates the comment).
 */
export function addPiiSafeValueCommand(authz: AuthzContext, input: AddPiiSafeValueInput) {
  authz.require("manage", "Source");
  const value = canonicalizePiiValue(input.kind, input.value);
  if (!value) throw new Error(`not a valid ${input.kind}: ${input.value}`);
  return withAudit(
    {
      action: "admin.pii.safe_value.create",
      ...actorFields(authz),
      targetType: "pii_safe_value",
      params: { kind: input.kind, value, comment: input.comment ?? null },
    },
    async () => {
      const { id } = await insertPiiSafeValue({
        kind: input.kind,
        value,
        comment: input.comment ?? null,
      });
      const { affectedDocuments } = await resyncDocumentsForSafeValue(input.kind, value);
      return { id, kind: input.kind, value, affectedDocuments };
    },
  );
}

export const AddPiiSafeValuesShape = {
  values: z
    .array(z.object({ kind: z.enum(PII_KINDS), value: z.string().min(1).max(320) }))
    .min(1)
    .max(100)
    .describe("Identifiers to vet as safe in one batch — any standard spelling."),
};
export const AddPiiSafeValuesSchema = z.object(AddPiiSafeValuesShape);
export type AddPiiSafeValuesInput = z.infer<typeof AddPiiSafeValuesSchema>;

/**
 * Vet several identifiers as safe in one sweep (the register's bulk action).
 * Canonicalizes and dedups up front so one invalid value fails the whole batch
 * before any write, then upserts + resyncs each distinct value. One audit row
 * covers the batch; the affected-document total sums every resync.
 */
export function addPiiSafeValuesCommand(authz: AuthzContext, input: AddPiiSafeValuesInput) {
  authz.require("manage", "Source");
  const seen = new Set<string>();
  const values: { kind: (typeof PII_KINDS)[number]; value: string }[] = [];
  for (const v of input.values) {
    const value = canonicalizePiiValue(v.kind, v.value);
    if (!value) throw new Error(`not a valid ${v.kind}: ${v.value}`);
    const key = `${v.kind}:${value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    values.push({ kind: v.kind, value });
  }
  return withAudit(
    {
      action: "admin.pii.safe_value.create",
      ...actorFields(authz),
      targetType: "pii_safe_value",
      params: { values },
    },
    async () => {
      let affectedDocuments = 0;
      for (const { kind, value } of values) {
        await insertPiiSafeValue({ kind, value, comment: null });
        const { affectedDocuments: n } = await resyncDocumentsForSafeValue(kind, value);
        affectedDocuments += n;
      }
      return { added: values.length, affectedDocuments };
    },
  );
}

/**
 * Un-vet a safe value. Documents containing it flag and mask again after the
 * resync pass.
 */
export function removePiiSafeValueCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "Source");
  return withAudit(
    {
      action: "admin.pii.safe_value.delete",
      ...actorFields(authz),
      targetType: "pii_safe_value",
      targetId: id,
      params: { id },
    },
    async () => {
      const removed = await deletePiiSafeValue(id);
      if (!removed) throw new Error("safe value not found");
      const { affectedDocuments } = await resyncDocumentsForSafeValue(removed.kind, removed.value);
      return { ...removed, affectedDocuments };
    },
  );
}
