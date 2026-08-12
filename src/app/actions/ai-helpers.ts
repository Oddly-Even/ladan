"use server";

import { getTranslations } from "next-intl/server";
import { requireCan } from "@/lib/auth/authz";
import { withAudit } from "@/lib/audit/audited";
import { generateAudienceMetadataDraft } from "@/lib/ai-helpers/audience-metadata";
import { loadCollectionBySlug } from "@/lib/providers/collections";
import { HelperCompletionError } from "@/lib/ai-helpers/helper-completion";

/**
 * Draft a collection's end-user-facing audience metadata (description +
 * example questions) from its sources and a sample of document titles. The
 * draft fills the audience form for review — it is NOT persisted here; saving
 * goes through the audited `updateCollectionAction`. Written in the ORG's
 * language (the text is relayed to chat users), not the operator's UI locale.
 */
export async function generateCollectionAudienceDraftAction(collectionSlug: string) {
  await requireCan("update", "Collection");
  const t = await getTranslations("Errors");
  const collection = await loadCollectionBySlug(collectionSlug);
  if (!collection) throw new Error(`collection ${collectionSlug} not found`);

  return withAudit(
    {
      action: "admin.ai_helper.generate",
      targetType: "collection",
      targetId: collection.id,
      params: { subtype: "collection_audience.draft", collectionSlug },
    },
    async () => {
      const draft = await generateAudienceMetadataDraft({ collectionSlug }).catch(
        (err: unknown) => {
          if (err instanceof HelperCompletionError && err.reason === "timeout") {
            throw new Error(t("audienceGenerationTimedOut"));
          }
          throw new Error(t("audienceGenerationFailed"));
        },
      );
      if (!draft.ok) {
        if (draft.reason === "no_helper_model") throw new Error(t("helperModelNotConfigured"));
        if (draft.reason === "no_content") throw new Error(t("audienceGenerationNoContent"));
        throw new Error(t("audienceGenerationFailed"));
      }
      return draft;
    },
  );
}
