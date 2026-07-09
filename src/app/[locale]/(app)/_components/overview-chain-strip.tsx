import { getTranslations } from "next-intl/server";
import { ArrowRight } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import type { InstanceChainState } from "@/lib/chain/chain-state";
import { ChainStrip, type ChainCellDef, type ChainCellTone } from "./chain-strip";

/**
 * Översikt's kedjeremsa — the chain källa → kunskapsyta → leverans → verktyg as
 * four stateful cells, replacing the old passive pipeline sentence. The FIRST
 * broken link is highlighted with its next action inline (deliver a space,
 * connect a chat), so a wizard drop-out sees exactly where the chain stops.
 * Once complete, the strip stays as a per-link health overview: counts, running
 * fetches, out-of-sync deliveries.
 */
export async function OverviewChainStrip({ state }: { state: InstanceChainState }) {
  const t = await getTranslations("Dashboard.chain");
  const { sources, spaces, deliveries, tools, firstBroken } = state;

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
    eyebrow: t("sources.eyebrow"),
    line: t("sources.count", { count: sources.count }),
    tone: sourcesTone,
    subline:
      sources.count === 0
        ? t("sources.emptySub")
        : sources.attention > 0
          ? t("sources.attention", { count: sources.attention })
          : sources.running > 0
            ? t("sources.running", { count: sources.running })
            : undefined,
    href: sources.attention > 0 ? "/sources?status=attention" : "/sources",
    highlighted: firstBroken === "sources",
  };

  const spacesCell: ChainCellDef = {
    key: "spaces",
    eyebrow: t("spaces.eyebrow"),
    line: t("spaces.count", { count: spaces.count }),
    tone: spaces.count === 0 ? "muted" : spaces.indexing > 0 ? "progress" : "ok",
    subline:
      spaces.count === 0
        ? t("spaces.emptySub")
        : spaces.indexing > 0
          ? t("spaces.indexing", { count: spaces.indexing })
          : undefined,
    href: "/collections",
    highlighted: firstBroken === "spaces",
  };

  const outOfSync = deliveries.outOfSync ?? 0;
  const deliveriesTone: ChainCellTone =
    deliveries.total === 0
      ? firstBroken === "deliveries"
        ? "warning"
        : "muted"
      : outOfSync > 0 || (deliveries.waiting > 0 && deliveries.active === 0)
        ? "warning"
        : "ok";
  const deliveriesCell: ChainCellDef = {
    key: "deliveries",
    eyebrow: t("deliveries.eyebrow"),
    line:
      deliveries.total === 0
        ? t("deliveries.none")
        : t("deliveries.count", { count: deliveries.total }),
    tone: deliveriesTone,
    subline:
      deliveries.total === 0
        ? t("deliveries.noneSub")
        : outOfSync > 0
          ? t("deliveries.outOfSync", { count: outOfSync })
          : deliveries.waiting > 0
            ? t("deliveries.waiting", { count: deliveries.waiting })
            : undefined,
    href: "/api-keys",
    highlighted: firstBroken === "deliveries",
    action:
      firstBroken === "deliveries" ? (
        <Button size="sm" nativeButton={false} render={<Link href="/api-keys?new=1" />}>
          {t("deliveries.deliver")}
          <ArrowRight className="size-3.5" />
        </Button>
      ) : undefined,
  };

  const toolCount = tools.connections + tools.chatEndpoints;
  const toolsCell: ChainCellDef = {
    key: "tools",
    eyebrow: t("tools.eyebrow"),
    line: toolCount === 0 ? t("tools.none") : t("tools.count", { count: toolCount }),
    tone: toolCount === 0 ? "muted" : "ok",
    subline: toolCount === 0 ? t("tools.noneSub") : undefined,
    href: toolCount === 0 ? undefined : "/integrations",
    highlighted: firstBroken === "tools",
    action:
      toolCount === 0 || firstBroken === "tools" ? (
        <Link
          href="/integrations"
          className="text-brand text-[12.5px] font-medium underline-offset-4 hover:underline"
        >
          {t("tools.connect")}
        </Link>
      ) : undefined,
  };

  return (
    <ChainStrip
      aria-label={t("ariaLabel")}
      cells={[sourcesCell, spacesCell, deliveriesCell, toolsCell]}
    />
  );
}
