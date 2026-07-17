/**
 * Web-adapter translation for `ServiceCommandError` — every server action that
 * can hit a service command or an ownership guard wraps its command call so
 * operators get localized copy. The management MCP surface deliberately does
 * NOT use this: it shows the error's stable English `message` verbatim.
 */
import { getTranslations } from "next-intl/server";

import { ServiceCommandError, type ServiceCommandErrorCode } from "./errors";

const KEYS: Record<ServiceCommandErrorCode, string> = {
  NO_KNOWLEDGE: "noKnowledge",
  NO_DOCUMENTS: "noDocuments",
  NO_USABLE_DOCUMENTS: "noUsableDocuments",
  ACCESS_ACK_REQUIRED: "accessAckRequired",
  ASSISTANT_REQUIRED: "assistantRequired",
  MIGRATION_PURPOSE_REQUIRED: "migrationPurposeRequired",
  MIGRATION_AUDIENCE_REQUIRED: "migrationAudienceRequired",
  MIGRATION_DESTINATION_REQUIRED: "migrationDestinationRequired",
  MIGRATION_ACCESS_ACK_REQUIRED: "migrationAccessAckRequired",
  MIGRATION_AMBIGUOUS_DELIVERY: "migrationAmbiguousDelivery",
  GRANT_SERVICE_OWNED: "grantServiceOwned",
  COLLECTION_SERVICE_ATTACHED: "collectionServiceAttached",
  ENDPOINT_SERVICE_CHANNEL: "endpointServiceChannel",
  CONNECTION_HAS_BINDINGS: "connectionHasBindings",
  ROTATION_UNAVAILABLE: "rotationUnavailable",
};

export async function withServiceErrorTranslation<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof ServiceCommandError)) throw error;
    const t = await getTranslations("Errors.services");
    throw new Error(t(KEYS[error.code], error.metadata));
  }
}
