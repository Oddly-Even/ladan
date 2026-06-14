/**
 * Static compatibility matrix between Ladan's Eneo integration surfaces and a
 * *released* Eneo. Mirrors the live Eneo openapi.json as of 2026-06 — see
 * docs/eneo.md ("Compatibility with released Eneo") for the operator-facing
 * version. "experimental" means the surface depends on Eneo capabilities that
 * exist only on unreleased Eneo branches; Ladan's side works and is labeled
 * accordingly in the UI.
 *
 * A stored `eneo_connection.baseUrl` would allow probing the connected
 * instance live instead of shipping a constant; deliberately not done yet.
 */

export type EneoCompatStatus = "works" | "experimental";

export type EneoCompatRowId =
  | "pairing"
  | "knowledgeTools"
  | "steeringPrompt"
  | "spaceProvisioning"
  | "identityForwarding"
  | "fileWorkbench"
  | "ingestFromChat";

export type EneoCompatRow = {
  id: EneoCompatRowId;
  status: EneoCompatStatus;
  /** Untranslated literal shown verbatim (PR numbers, header names). */
  reference?: string;
};

export const ENEO_COMPATIBILITY: readonly EneoCompatRow[] = [
  { id: "pairing", status: "works" },
  { id: "knowledgeTools", status: "works" },
  { id: "steeringPrompt", status: "works" },
  // Outward grant→space provisioning: register at root, enable on space +
  // assistant. Verified against latest Eneo develop (spaces/assistants/mcp APIs).
  { id: "spaceProvisioning", status: "works" },
  { id: "identityForwarding", status: "experimental", reference: "Eneo PR #464" },
  { id: "fileWorkbench", status: "experimental" },
  { id: "ingestFromChat", status: "experimental" },
];
