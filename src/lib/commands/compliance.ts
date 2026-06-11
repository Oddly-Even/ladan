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

export const ListPiiIdentifiersShape = {
  kind: z.enum(PII_KINDS).optional().describe("Restrict to one identifier kind."),
  search: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("Case-insensitive substring filter on the identifier value."),
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).optional(),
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
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).optional(),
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
