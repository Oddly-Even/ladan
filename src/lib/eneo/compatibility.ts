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

export type EneoCaveatId = "fileReferenceStorage" | "mcpAppsRendering";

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
];
