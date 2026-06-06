/**
 * Type for the Eneo-side state persisted on an `eneo_connection` after a
 * successful pairing. Lives in its own file (no DB / service imports) so the
 * Drizzle schema can `$type<EneoPairingConfig>()` the `eneo_config` column
 * without pulling the service layer into the schema module (avoids a cycle).
 *
 * Unlike OpenWebUI (where Ladan registers OpenAPI tool servers + a bridge),
 * Eneo speaks native MCP over Streamable HTTP, so pairing only records, per
 * exposed Ladan server, the id Eneo assigned to the registered MCP server —
 * enough to reconcile a re-pair and tear it down on unpair.
 */

/** One Ladan MCP server exposed into Eneo, with the id Eneo assigned it. */
export type EneoExposedServer = {
  /** The Ladan `mcp_server.id` that was exposed. */
  ladanServerId: string;
  /** The Ladan slug — used to build the `http_url` and reconcile by URL. */
  slug: string;
  /** The id Eneo assigned to the registered MCP server (its `mcp_servers` row). */
  eneoMcpServerId: string;
  /**
   * The effective name registered in Eneo — the operator's override, else the
   * default branded name. Pre-fills the Manage dialog and labels the registered
   * server in the UI. Optional for back-compat with rows written before names
   * were operator-settable (re-pair rewrites it).
   */
  name?: string;
};

/** Eneo-side state created at pairing time; null on the row until paired. */
export type EneoPairingConfig = {
  exposed: EneoExposedServer[];
};
