export type ServiceCommandErrorCode =
  | "SERVICE_NOT_FOUND"
  | "ACTIVE_CHANNELS_BLOCK_ARCHIVE"
  | "CHANNELS_BLOCK_DELETE"
  | "COLLECTION_NOT_ATTACHED"
  | "LAST_KNOWLEDGE_ACTIVE_CHANNEL"
  | "GRANT_NOT_FOUND"
  | "GRANT_REVOKED"
  | "GRANT_ALREADY_ATTACHED"
  | "GRANT_ADMIN_CAPABILITIES"
  | "SERVICE_KNOWLEDGE_REQUIRED"
  | "GRANT_UNRESTRICTED"
  | "CHANNEL_SCOPE_MISMATCH"
  | "CHANNEL_CAPABILITY_MISMATCH"
  | "CHANNEL_NOT_FOUND"
  | "CHANNEL_ACTIVE"
  | "CHANNEL_REVOKED"
  | "CHANNEL_TARGET_MISSING"
  | "INTEGRATION_KNOWLEDGE_CONFLICT"
  | "MIGRATION_NOT_APPLICABLE"
  | "NO_KNOWLEDGE"
  | "NO_DOCUMENTS"
  | "NO_USABLE_DOCUMENTS"
  | "ACCESS_ACK_REQUIRED"
  | "ASSISTANT_REQUIRED"
  | "MIGRATION_PURPOSE_REQUIRED"
  | "MIGRATION_AUDIENCE_REQUIRED"
  | "MIGRATION_DESTINATION_REQUIRED"
  | "MIGRATION_ACCESS_ACK_REQUIRED"
  | "MIGRATION_AMBIGUOUS_DELIVERY"
  /** A generic grant mutation hit a grant that is a service channel. */
  | "GRANT_SERVICE_OWNED"
  /** Collection deletion blocked while attached to one or more services. */
  | "COLLECTION_SERVICE_ATTACHED"
  /** Completion-endpoint scope/delete blocked while its grant is a service channel. */
  | "ENDPOINT_SERVICE_CHANNEL"
  /** Connection deletion blocked while grant bindings remain on it. */
  | "CONNECTION_HAS_BINDINGS"
  /** Rotation is not available for this channel mode (internal bearer). */
  | "ROTATION_UNAVAILABLE"
  /** A channel mode does not match the grant surface or existing delivery. */
  | "CHANNEL_MODE_INCOMPATIBLE"
  /** A managed channel operation failed after its retry state was persisted. */
  | "CHANNEL_OPERATION_FAILED"
  /** The service's knowledge is not wired into any MCP endpoint. */
  | "NO_REACHABLE_ENDPOINT"
  /** The destination cannot authenticate against any of the service's endpoints. */
  | "ENDPOINT_AUTH_UNSUPPORTED";

/**
 * Command-layer error with a stable code. The `message` is a clear, stable
 * ENGLISH sentence — management-MCP callers see it verbatim. Web adapters
 * translate by `code` (+ `metadata` as ICU params) via
 * `withServiceErrorTranslation`, so operators get localized copy while the
 * machine surface stays stable.
 */
export class ServiceCommandError extends Error {
  constructor(
    public readonly code: ServiceCommandErrorCode,
    public readonly metadata: Record<string, string | number> = {},
    message?: string,
  ) {
    super(message ?? code);
    this.name = "ServiceCommandError";
  }
}
