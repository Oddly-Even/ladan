import type { Metadata } from "next";
import { getFormatter, getLocale, getNow, getTranslations } from "next-intl/server";

import { authorize } from "@/lib/auth/authz";
import { loadBriefFacts } from "@/lib/brief/facts";
import { resolveBriefMode } from "@/lib/brief/mode";
import { composeBrief } from "@/lib/brief/compose";
import { briefFactsSignature, briefFactsSnapshot } from "@/lib/brief/signature";
import { markBriefPending, readBriefCache, type BriefLocale } from "@/lib/brief/cache";
import { recordBriefVisit } from "@/lib/brief/visits";
import type { BriefEnrichment, BriefI18n } from "@/lib/brief/types";
import { enqueueBriefEnrich } from "@/lib/queue/eval-queue";
import { REPORTING_TIME_ZONE } from "@/lib/usage/period";
import { formatCost } from "@/lib/format";
import { logger } from "@/lib/logger";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { listEmbeddingModelOptions } from "@/lib/providers/embedding-models";
import { BriefView } from "./_components/brief/brief-view";
import type { BriefAddSourceProps } from "./_components/brief/brief-actions";

export const dynamic = "force-dynamic";

const log = logger.child({ component: "brief-page" });

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Brief");
  return { title: t("metaTitle") };
}

/**
 * Morgonbriefen — the Översikt page. Deterministic on every render: record the
 * visit, load the facts the operator's ability may see, resolve the life-phase
 * mode, compose the templated brief. The LLM layer (mode 04's headline +
 * lead-ins) is read from the day cache when its facts signature matches;
 * otherwise the templated text renders NOW and generation is enqueued in the
 * background — the page is never blocked by, and can never break on, the LLM.
 */
export default async function BriefPage() {
  const auth = await authorize();
  const [{ prevVisitAt }, t, format, now, locale] = await Promise.all([
    recordBriefVisit(auth.user.id),
    getTranslations("Brief"),
    getFormatter(),
    getNow(),
    getLocale(),
  ]);

  const facts = await loadBriefFacts(auth.ability, { prevVisitAt, now });
  const mode = resolveBriefMode(facts);

  // Mode 04 (non-calm) carries the LLM layer. Cache hit on (day, locale,
  // signature) → render enriched; anything else → claim + enqueue, render
  // templated. Enqueue failures are logged and swallowed — same guarantee.
  let enrichment: BriefEnrichment | null = null;
  if (mode.kind === "operating" && !mode.calm) {
    const briefLocale: BriefLocale = locale === "en" ? "en" : "sv";
    const signature = briefFactsSignature(facts);
    try {
      const cached = await readBriefCache(facts.day, briefLocale);
      if (cached && cached.factsSignature === signature && cached.status === "ready") {
        enrichment = cached.enrichment;
      } else if (!cached || cached.factsSignature !== signature) {
        await markBriefPending(facts.day, briefLocale, signature);
        await enqueueBriefEnrich({
          day: facts.day,
          locale: briefLocale,
          signature,
          snapshot: briefFactsSnapshot(facts),
        });
      }
    } catch (err) {
      log.warn(
        { err: err instanceof Error ? err.message : String(err) },
        "brief enrichment cache unavailable — rendering templated",
      );
    }
  }

  const i18n: BriefI18n = {
    t: (key, values) => t(key, values),
    formatDate: (d) =>
      format.dateTime(d, {
        weekday: "long",
        day: "numeric",
        month: "long",
        timeZone: REPORTING_TIME_ZONE,
      }),
    formatTime: (d) =>
      format.dateTime(d, { hour: "2-digit", minute: "2-digit", timeZone: REPORTING_TIME_ZONE }),
    formatRelative: (d) => format.relativeTime(d, now),
    formatMonth: (d) => format.dateTime(d, { month: "long", timeZone: REPORTING_TIME_ZONE }),
    formatCurrency: (amount, currency) => formatCost(amount, currency, format),
  };

  const model = composeBrief(facts, mode, i18n, enrichment);

  // Mode 01's "Lägg till en källa manuellt" mounts the shared source-type
  // picker, which wants the collection + embedding-model options (both trivial
  // reads on an empty instance).
  let addSource: BriefAddSourceProps | null = null;
  if (model.actions.some((a) => a.behavior.type === "addSource")) {
    const [collections, modelOptions] = await Promise.all([
      listCollectionsWithStats(),
      listEmbeddingModelOptions(),
    ]);
    addSource = {
      availableCollections: collections
        .filter((c) => !c.externallyManaged)
        .map((c) => ({ slug: c.slug, name: c.name, embeddingModelName: c.modelName })),
      embeddingModels: modelOptions.models,
      defaultEmbeddingModelId: modelOptions.defaultId ?? undefined,
    };
  }

  return <BriefView model={model} addSource={addSource} />;
}
