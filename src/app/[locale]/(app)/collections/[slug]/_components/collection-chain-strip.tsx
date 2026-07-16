import { getTranslations } from "next-intl/server";
import { CircleDashed } from "lucide-react";

import { Link } from "@/i18n/navigation";
import {
  ChainStrip,
  type ChainCellDef,
  type ChainCellTone,
} from "@/app/[locale]/(app)/_components/chain-strip";
import { NewApiKeyDialog } from "@/app/[locale]/(app)/api-keys/new-api-key-dialog";
import type { CollectionDeliveryState } from "@/lib/chain/delivery-status";

/**
 * The collection page's kedjeremsa — the full four-link chain grammar
 * (KÄLLOR → DENNA YTA → ÅTKOMST → VERKTYG) scoped to ONE space, with the yta
 * cell marked "you are here". Its whole reason to exist is lifting "Gör denna
 * yta sökbar" out of the Åtkomst tab: the CTA sits on whichever link is the
 * first broken one — mint a grant when none reaches the space, connect a tool
 * when a grant waits unbound — and retires once the chain is complete.
 */
export async function CollectionChainStrip({
  sources,
  capabilityCount,
  delivery,
  collectionId,
  collectionSlug,
  wizardCollections,
}: {
  sources: {
    count: number;
    /** running + queued across the space's source catalog. */
    running: number;
    /** failed + overdue. */
    attention: number;
    /** The single source's title when the space has exactly one, else null. */
    soleTitle: string | null;
  };
  /** Capability bundles the paired knowledge endpoint exposes (search is always one). */
  capabilityCount: number;
  delivery: {
    state: CollectionDeliveryState;
    /** Non-revoked grants reaching this space. */
    grantCount: number;
    /** Reaching grants that are live in a tool right now. */
    activeCount: number;
  };
  collectionId: string;
  collectionSlug: string;
  wizardCollections: { id: string; slug: string; name: string }[];
}) {
  const [t, tChain, tStates, tExposure] = await Promise.all([
    getTranslations("Collections.detail.chain"),
    getTranslations("Chain"),
    getTranslations("DeliveryState"),
    getTranslations("Collections.mcpExposure"),
  ]);

  const sourcesTone: ChainCellTone =
    sources.count === 0
      ? "muted"
      : sources.attention > 0
        ? "warning"
        : sources.running > 0
          ? "progress"
          : "ok";
  const sourcesCell: ChainCellDef = {
    key: "sources",
    eyebrow: sources.count > 0 ? `${tChain("sources")} · ${sources.count}` : tChain("sources"),
    line: sources.soleTitle ?? t("sourcesCount", { count: sources.count }),
    tone: sourcesTone,
    subline:
      sources.attention > 0
        ? t("sourcesAttention", { count: sources.attention })
        : sources.running > 0
          ? t("sourcesRunning", { count: sources.running })
          : undefined,
  };

  const spaceCell: ChainCellDef = {
    key: "space",
    eyebrow: tChain("spaceCurrent"),
    line: t("spaceCapabilities", { count: capabilityCount }),
    tone: "ok",
    subline: t("spaceSub"),
    emphasis: "current",
  };

  const notDelivered = delivery.state === "notDelivered";
  const accessCell: ChainCellDef = notDelivered
    ? {
        key: "access",
        eyebrow: tChain("access"),
        line: tStates("notDelivered"),
        tone: "warning",
        // Not-yet-delivered reads as an open link (dashed circle), not a fault —
        // warm-toned per the design, hence the icon override over the tone default.
        icon: <CircleDashed aria-hidden className="text-warning size-4 shrink-0" />,
        subline: t("notDeliveredSub"),
        emphasis: "warning",
        action: (
          <NewApiKeyDialog
            collections={wizardCollections}
            initialCollectionIds={[collectionId]}
            triggerLabel={tExposure("createGrant")}
            triggerSize="sm"
            triggerVariant="default"
          />
        ),
      }
    : {
        key: "access",
        eyebrow: tChain("access"),
        line: t("accessCount", { count: delivery.grantCount }),
        tone: "ok",
        // The reaching grants and their sync state live on the Åtkomst tab.
        href: `/collections/${collectionSlug}?tab=endpoints`,
      };

  // The tool link carries what the folded delivery state says about the LAST
  // hop: a grant exists but no tool consumes it (waiting), a bound tool
  // drifted (outOfSync), or the space is live (active). Dimmed until a grant
  // exists at all — the access cell owns that first fix.
  const toolsCell: ChainCellDef = notDelivered
    ? { key: "tools", eyebrow: tChain("tools"), line: t("toolsNone"), tone: "muted" }
    : delivery.state === "waiting"
      ? {
          key: "tools",
          eyebrow: tChain("tools"),
          line: tStates("waiting"),
          tone: "warning",
          subline: t("waitingSub"),
          emphasis: "warning",
          action: (
            <Link
              href="/integrations"
              className="text-brand hover:text-brand-strong text-[12.5px] font-medium underline-offset-4 hover:underline"
            >
              {t("toolsConnectCta")}
            </Link>
          ),
        }
      : delivery.state === "outOfSync"
        ? {
            key: "tools",
            eyebrow: tChain("tools"),
            line: tStates("outOfSync"),
            tone: "warning",
            subline: t("outOfSyncSub"),
            href: `/collections/${collectionSlug}?tab=endpoints`,
          }
        : {
            key: "tools",
            eyebrow: tChain("tools"),
            line: tStates("active"),
            tone: "ok",
            subline: t("activeSub", { count: delivery.activeCount }),
          };

  return (
    <ChainStrip
      aria-label={t("ariaLabel")}
      cells={[sourcesCell, spaceCell, accessCell, toolsCell]}
    />
  );
}
