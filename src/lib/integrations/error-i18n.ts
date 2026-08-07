/**
 * Web-adapter translation for integration-connection faults, the sibling of
 * `@/lib/services/error-i18n`. Server actions that talk to an external
 * integration wrap their command call so the operator reads localized copy
 * naming the fix — not `Eneo API 401 for /spaces/: {"detail":…}`, and not the
 * opaque digest Next.js substitutes for a thrown action error in production.
 *
 * The management MCP surface deliberately does NOT use this: it shows the
 * error's stable English `message` verbatim.
 */
import { getTranslations } from "next-intl/server";

import { ConnectionProbeError } from "./connection-probe";
import { IntegrationAuthError, IntegrationUnreachableError } from "@/lib/net/integration-fetch";
import { logger } from "@/lib/logger";

/**
 * Translate a classified integration fault, or `null` when the error is not one
 * — callers rethrow those unchanged so genuine bugs keep their stack.
 */
export async function translateIntegrationError(error: unknown): Promise<Error | null> {
  const t = await getTranslations("Errors.integrations");

  if (error instanceof ConnectionProbeError) {
    return new Error(t(error.reason, { integration: error.integration, url: error.baseUrl }));
  }
  if (error instanceof IntegrationAuthError) {
    return new Error(t("unauthorized", { integration: error.integration, url: error.baseUrl }));
  }
  if (error instanceof IntegrationUnreachableError) {
    return new Error(t("unreachable", { integration: error.integration, url: error.baseUrl }));
  }
  return null;
}

/** Run a command, translating any classified integration fault it raises. */
export async function withIntegrationErrorTranslation<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const translated = await translateIntegrationError(error);
    if (!translated) throw error;
    logger.warn({ err: error }, "integration connection fault");
    throw translated;
  }
}
