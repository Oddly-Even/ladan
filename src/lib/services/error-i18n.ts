/**
 * Web-adapter translation for `ServiceCommandError` — every server action that
 * can hit a service command or an ownership guard wraps its command call so
 * operators get localized copy. The management MCP surface deliberately does
 * NOT use this: it shows the error's stable English `message` verbatim.
 */
import { getTranslations } from "next-intl/server";
import { logger } from "@/lib/logger";

import { ServiceCommandError, type ServiceCommandErrorCode } from "./errors";

const KEYS: Record<ServiceCommandErrorCode, string> = {
  SERVICE_NOT_FOUND: "serviceNotFound",
  ACTIVE_CHANNELS_BLOCK_ARCHIVE: "activeChannelsBlockArchive",
  CHANNELS_BLOCK_DELETE: "channelsBlockDelete",
  COLLECTION_NOT_ATTACHED: "collectionNotAttached",
  LAST_KNOWLEDGE_ACTIVE_CHANNEL: "lastKnowledgeActiveChannel",
  GRANT_NOT_FOUND: "grantNotFound",
  GRANT_REVOKED: "grantRevoked",
  GRANT_ALREADY_ATTACHED: "grantAlreadyAttached",
  GRANT_ADMIN_CAPABILITIES: "grantAdminCapabilities",
  GRANT_UNRESTRICTED: "grantUnrestricted",
  CHANNEL_SCOPE_MISMATCH: "channelScopeMismatch",
  CHANNEL_CAPABILITY_MISMATCH: "channelCapabilityMismatch",
  CHANNEL_NOT_FOUND: "channelNotFound",
  CHANNEL_ACTIVE: "channelActive",
  CHANNEL_REVOKED: "channelRevoked",
  CHANNEL_TARGET_MISSING: "channelTargetMissing",
  MIGRATION_NOT_APPLICABLE: "migrationNotApplicable",
  NO_INPUT_PATH: "noInputPath",
  RUNTIME_PREREQ_MISSING: "runtimePrereqMissing",
  NO_DOCUMENTS: "noDocuments",
  NO_USABLE_DOCUMENTS: "noUsableDocuments",
  ACCESS_ACK_REQUIRED: "accessAckRequired",
  PUBLIC_CHANNEL_CAPABILITY: "publicChannelCapability",
  PUBLIC_CHANNEL_SENSITIVITY: "publicChannelSensitivity",
  REST_INTAKE_REQUIRES_INGEST: "restIntakeRequiresIngest",
  REST_INTAKE_SOURCE_OUT_OF_SCOPE: "restIntakeSourceOutOfScope",
  ASSISTANT_REQUIRED: "assistantRequired",
  MIGRATION_PURPOSE_REQUIRED: "migrationPurposeRequired",
  MIGRATION_AUDIENCE_REQUIRED: "migrationAudienceRequired",
  MIGRATION_DESTINATION_REQUIRED: "migrationDestinationRequired",
  MIGRATION_ACCESS_ACK_REQUIRED: "migrationAccessAckRequired",
  MIGRATION_AMBIGUOUS_DELIVERY: "migrationAmbiguousDelivery",
  GRANT_SERVICE_OWNED: "grantServiceOwned",
  COLLECTION_SERVICE_ATTACHED: "collectionServiceAttached",
  CONNECTION_HAS_BINDINGS: "connectionHasBindings",
  ROTATION_UNAVAILABLE: "rotationUnavailable",
  GRANT_PROVISIONED_ROTATION: "grantProvisionedRotation",
  RUNTIME_POLICY_MODEL_MISSING: "runtimePolicyModelMissing",
  RUNTIME_POLICY_MODEL_CLEARANCE: "runtimePolicyModelClearance",
  RUNTIME_POLICY_FLOOR_LOWERED: "runtimePolicyFloorLowered",
  EVAL_ARM_NOT_SERVICE_OWNED: "evalArmNotServiceOwned",
  CHANNEL_MODE_INCOMPATIBLE: "channelModeIncompatible",
  CHANNEL_OPERATION_FAILED: "channelOperationFailed",
};

export async function withServiceErrorTranslation<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const t = await getTranslations("Errors.services");
    if (error instanceof ServiceCommandError) {
      throw new Error(t(KEYS[error.code], error.metadata));
    }
    logger.error({ err: error }, "unexpected service action failure");
    throw new Error(t("operationFailed"));
  }
}
