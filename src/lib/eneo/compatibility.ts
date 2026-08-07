/**
 * Known caveats of Ladan's Eneo integration: the surfaces whose behaviour
 * depends on how the Eneo side is deployed. Ladan's side works and is labeled
 * accordingly; each entry names what the Eneo deployment must provide for it to
 * light up. The everyday paths (provisioning, knowledge tools, steering) work
 * against a released Eneo and are not listed here. See docs/eneo.md
 * ("Eneo-side limitations") for the operator-facing version.
 *
 * The former `fileWorkbench` / `ingestFromChat` caveats ("needs Eneo to hand
 * file URLs to the tools") are retired: Eneo #464 ships exactly that, surfacing
 * each attachment's original as a signed download URL the model can pass to a
 * URL-accepting MCP tool. What remains is a deployment prerequisite, not a
 * missing capability — hence the single entry below.
 */

export type EneoCaveatId = "fileReferenceStorage";

export type EneoCaveat = {
  id: EneoCaveatId;
  /** Untranslated literal shown verbatim (PR numbers, header names). */
  reference?: string;
};

export const ENEO_CAVEATS: readonly EneoCaveat[] = [
  { id: "fileReferenceStorage", reference: "Eneo #464" },
];
