/**
 * Shape persisted on `openwebui_connection.owui_config` once a connection is
 * set up — a record of the OpenWebUI-side state the setup flow created, so a
 * re-run can reconcile idempotently and an unpair can tear it down.
 *
 * Lives in its own module (not `schema.ts`, not `connection.ts`) so both the
 * Drizzle table type and the service layer can import it without a cycle.
 */
export type OwuiPairingConfig = {
  /** OpenWebUI id of the pushed `ladan_file_bridge` tool. */
  bridgeToolId: string;
  /** Whether `ENABLE_FORWARD_USER_INFO_HEADERS` was set during setup. */
  forwardHeadersSet: boolean;
  /** Slash-commands Ladan installed into OpenWebUI's Prompts (teardown list). */
  providedPromptCommands?: string[];
  /** Id of the announcement banner Ladan set in OpenWebUI's config, if any. */
  bannerId?: string;
};
