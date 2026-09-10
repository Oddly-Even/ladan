/**
 * Known caveats of Ladan's Eneo integration: the surfaces whose behaviour
 * depends on the Eneo side. Ladan's side works and is labeled accordingly;
 * each entry names what the Eneo side must provide for it to light up. The
 * everyday paths (provisioning, knowledge tools, steering) work against a
 * released Eneo and are not listed here. See docs/eneo.md ("Eneo-side
 * limitations") for the operator-facing version.
 *
 * The former `fileWorkbench` / `ingestFromChat` caveats ("needs Eneo to hand
 * file URLs to the tools") are retired: Eneo #464 ships exactly that, surfacing
 * each attachment's original as a signed download URL the model can pass to a
 * URL-accepting MCP tool. Eneo 2.2 ships with S3 object storage, so what
 * remains is a version prerequisite, not a missing capability — hence the
 * single entry below.
 */

export type EneoCaveatId =
  | "fileReferenceStorage"
  | "mcpAppsRendering"
  | "personalChatGovernance"
  | "serverInstructions";

export type EneoCaveat = {
  id: EneoCaveatId;
  /** Untranslated literal shown verbatim (PR numbers, header names). */
  reference?: string;
};

export const ENEO_CAVEATS: readonly EneoCaveat[] = [
  { id: "fileReferenceStorage", reference: "Eneo #464" },
  // Ladan's interactive result widgets (the `resultUi` policy: search cards,
  // tabular grid, charts) render only in clients that implement the MCP Apps
  // extension and declare its ui capability. Eneo shows the text channel
  // instead — same data, no interactivity. Ladan detects the capability per
  // connection, so this lights up on the Eneo side without a Ladan change.
  { id: "mcpAppsRendering", reference: "MCP Apps (SEP-1865)" },
  // Publishing to every user's personal chat goes through Eneo's tenant-wide
  // governance policy. Eneo clears the allowlist while its "allow tools in
  // the personal assistant" switch is off, and Ladan never flips that switch
  // — so until an Eneo admin turns it on, the channel is registered but
  // reads `surface_disabled`.
  { id: "personalChatGovernance", reference: "Eneo #417" },
  // Eneo drops the MCP `instructions` a server returns at initialize and
  // never shows a server's description to the model, so in the personal chat
  // Ladan's steering reaches the model through tool descriptions only. The
  // companion Eneo change appends each ACTIVE server's instructions to the
  // prompt (following the user's per-server toggle); once it ships, the
  // per-grant instructions Ladan already returns light up unchanged.
  { id: "serverInstructions", reference: "MCP initialize.instructions" },
];
