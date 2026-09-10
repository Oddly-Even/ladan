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
  | "GRANT_UNRESTRICTED"
  | "CHANNEL_SCOPE_MISMATCH"
  | "CHANNEL_CAPABILITY_MISMATCH"
  | "CHANNEL_NOT_FOUND"
  | "CHANNEL_ACTIVE"
  | "CHANNEL_REVOKED"
  | "CHANNEL_TARGET_MISSING"
  | "MIGRATION_NOT_APPLICABLE"
  /** The declared behavior reads a durable corpus, but no knowledge space is attached. */
  | "NO_INPUT_PATH"
  /** A declared capability needs a deployment-default model that is not registered. */
  | "RUNTIME_PREREQ_MISSING"
  | "NO_DOCUMENTS"
  | "NO_USABLE_DOCUMENTS"
  /** A public (anonymous) channel with a session-intake capability declared. */
  | "PUBLIC_CHANNEL_CAPABILITY"
  /** A session-intake capability enabled while a live public channel exists. */
  | "PUBLIC_CHANNEL_CAPABILITY_LIVE"
  /** A public (anonymous) channel over content classified above `public`. */
  | "PUBLIC_CHANNEL_SENSITIVITY"
  /** REST intake needs the service to declare the `ingest` capability. */
  | "REST_INTAKE_REQUIRES_INGEST"
  /** REST intake asked for a push source outside the service's knowledge. */
  | "REST_INTAKE_SOURCE_OUT_OF_SCOPE"
  | "ASSISTANT_REQUIRED"
  | "MIGRATION_PURPOSE_REQUIRED"
  | "MIGRATION_AUDIENCE_REQUIRED"
  | "MIGRATION_DESTINATION_REQUIRED"
  | "MIGRATION_AMBIGUOUS_DELIVERY"
  /** A generic grant mutation hit a grant that is a service channel. */
  | "GRANT_SERVICE_OWNED"
  /** Collection deletion blocked while attached to one or more services. */
  | "COLLECTION_SERVICE_ATTACHED"
  /** Completion-endpoint scope/delete blocked while its grant is a service channel. */
  /** Connection deletion blocked while grant bindings remain on it. */
  | "CONNECTION_HAS_BINDINGS"
  /** Rotation is not available for this channel mode (internal bearer). */
  | "ROTATION_UNAVAILABLE"
  /** Raw rotation refused: the grant's bearer lives inside an integration target. */
  | "GRANT_PROVISIONED_ROTATION"
  /** A pinned runtime-policy model does not exist, or is not of the pinned kind. */
  | "RUNTIME_POLICY_MODEL_MISSING"
  /** A pinned runtime-policy model may not process the service's content. */
  | "RUNTIME_POLICY_MODEL_CLEARANCE"
  /** A delegated caller tried to lower the authority floor it inherits. */
  | "RUNTIME_POLICY_FLOOR_LOWERED"
  /** An eval arm ran on a standalone grant, so it has no service to promote into. */
  | "EVAL_ARM_NOT_SERVICE_OWNED"
  /** A channel mode does not match the grant surface or existing delivery. */
  | "CHANNEL_MODE_INCOMPATIBLE"
  /** A managed channel operation failed after its retry state was persisted. */
  | "CHANNEL_OPERATION_FAILED";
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
