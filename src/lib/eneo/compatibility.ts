/**
 * Known caveats of Ladan's Eneo integration: the surfaces that depend on Eneo
 * capabilities which exist only on unreleased Eneo branches. Ladan's side works
 * and is labeled accordingly; each entry names what an Eneo release must ship
 * for it to light up. The everyday paths (provisioning, knowledge tools,
 * steering) work against a released Eneo and are not listed here. Mirrors the
 * live Eneo openapi.json as of 2026-06 — see docs/eneo.md ("Compatibility with
 * released Eneo") for the operator-facing version.
 */

export type EneoCaveatId = "fileWorkbench" | "ingestFromChat";

export type EneoCaveat = {
  id: EneoCaveatId;
  /** Untranslated literal shown verbatim (PR numbers, header names). */
  reference?: string;
};

export const ENEO_CAVEATS: readonly EneoCaveat[] = [
  { id: "fileWorkbench" },
  { id: "ingestFromChat" },
];
