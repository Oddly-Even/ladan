export type ServiceCommandErrorCode =
  | "NO_KNOWLEDGE"
  | "NO_DOCUMENTS"
  | "NO_USABLE_DOCUMENTS"
  | "ACCESS_ACK_REQUIRED"
  | "ASSISTANT_REQUIRED"
  | "MIGRATION_PURPOSE_REQUIRED"
  | "MIGRATION_AUDIENCE_REQUIRED"
  | "MIGRATION_DESTINATION_REQUIRED"
  | "MIGRATION_ACCESS_ACK_REQUIRED"
  | "MIGRATION_AMBIGUOUS_DELIVERY";

export class ServiceCommandError extends Error {
  constructor(
    public readonly code: ServiceCommandErrorCode,
    public readonly metadata: Record<string, string | number> = {},
  ) {
    super(code);
    this.name = "ServiceCommandError";
  }
}
