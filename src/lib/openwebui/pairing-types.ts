/**
 * Shape persisted on `openwebui_connection.owui_config` once a connection is
 * paired — a record of the OpenWebUI-side state the pairing flow created, so a
 * re-pair can reconcile idempotently and an unpair can tear it down.
 *
 * Lives in its own module (not `schema.ts`, not `connection.ts`) so both the
 * Drizzle table type and the service layer can import it without a cycle.
 */
export type OwuiPairingConfig = {
  /** Tool-server entry URLs registered in OpenWebUI (one per exposed MCP server). */
  toolServerUrls: string[];
  /**
   * Subset of `toolServerUrls` OpenWebUI reported it could not reach at last pair
   * (verified via OpenWebUI's tool-server verify endpoint). Drives the
   * "incomplete pairing" warning badge; reflects last-pair state.
   */
  unreachableToolServers?: string[];
  /** OpenWebUI id of the pushed `ladan_file_bridge` tool. */
  bridgeToolId: string;
  /** Whether `ENABLE_FORWARD_USER_INFO_HEADERS` was set during pairing. */
  forwardHeadersSet: boolean;
  /** Slash-commands Ladan installed into OpenWebUI's Prompts (teardown list). */
  providedPromptCommands?: string[];
  /** Id of the turnkey "Knowledge Assistant" model preset Ladan provisioned, if any. */
  assistantModelId?: string;
  /** Id of the announcement banner Ladan set in OpenWebUI's config, if any. */
  bannerId?: string;
  /** The banner text last written (so the manage UI can prefill + round-trip it). */
  bannerText?: string;
};
