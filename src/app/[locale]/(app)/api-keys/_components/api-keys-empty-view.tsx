"use client";

import { PackageCheck } from "lucide-react";
import { useTranslations } from "next-intl";

import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { ChainStrip, type ChainCellDef } from "@/app/[locale]/(app)/_components/chain-strip";
import { NewApiKeyDialog } from "../new-api-key-dialog";

const MAX_PENDING_LINKS = 5;

type CollectionOption = {
  id: string;
  slug: string;
  name: string;
  tabularState?: "pending" | "ready";
};

/**
 * The Åtkomster zero-state — the only sidebar object a new operator can't
 * guess at, so the empty page defines it: what a delivery IS (the link that
 * makes a knowledge space searchable in a tool), the shared four-link chain
 * strip in the same grammar as the wizard and Översikt, and two entrances that
 * both lead to the one delivery dialog ("Leverera en yta" here, "Koppla ett
 * verktyg först" via Integrations). The trailing line lists the spaces waiting
 * for their first delivery so the page is never a dead end.
 */
export function ApiKeysEmptyView({
  collections,
  pending,
}: {
  collections: CollectionOption[];
  /** Collections no grant reaches yet — "N ytor väntar på åtkomst". */
  pending: { slug: string; name: string }[];
}) {
  const t = useTranslations("ApiKeys.emptyView");
  const tChain = useTranslations("Chain");
  const shownPending = pending.slice(0, MAX_PENDING_LINKS);
  const pendingOverflow = pending.length - shownPending.length;
  const firstPendingName = pending[0]?.name ?? null;

  // Illustrative strip (`icon: null` — no live state to report), in the same
  // four-link grammar and vocabulary as every other chain surface. The access
  // cell is the one this page mints, hence the "current" emphasis.
  const cells: ChainCellDef[] = [
    {
      key: "sources",
      eyebrow: tChain("sources"),
      line: t("diagramSourceDetail"),
      tone: "ok",
      icon: null,
    },
    {
      key: "space",
      eyebrow: tChain("space"),
      line: firstPendingName ?? t("diagramSpaceFallback"),
      tone: "ok",
      icon: null,
    },
    {
      key: "access",
      eyebrow: tChain("access"),
      line: t("diagramDeliveryDetail"),
      tone: "ok",
      icon: null,
      emphasis: "current",
    },
    {
      key: "tools",
      eyebrow: tChain("tools"),
      line: t("diagramToolDetail"),
      tone: "ok",
      icon: null,
    },
  ];

  return (
    <div className="flex flex-1 items-center justify-center px-6 py-10">
      <div className="flex max-w-xl flex-col items-center gap-5 text-center">
        <div className="bg-surface-2 ring-border flex size-11 items-center justify-center rounded-xl ring-1">
          <PackageCheck className="text-muted-foreground size-5" strokeWidth={1.5} aria-hidden />
        </div>

        <div className="grid gap-1.5">
          <h1 className="font-heading text-[19px] leading-tight font-bold tracking-[-0.015em]">
            {t("title")}
          </h1>
          <p className="text-muted-foreground text-[13px] leading-relaxed">{t("body")}</p>
        </div>

        <ChainStrip
          variant="bare"
          aria-label={t("diagramLabel")}
          cells={cells}
          className="justify-center"
        />

        <div className="flex flex-wrap items-center justify-center gap-2">
          {/* Services own the operator journey — the primary entrance builds a
              service (which mints its own channel grants); hand-minted access
              is the standalone/advanced path. */}
          <Button nativeButton={false} render={<Link href="/services/new" />}>
            {t("ctaCreateService")}
          </Button>
          <NewApiKeyDialog collections={collections} triggerLabel={t("ctaStandalone")} />
          <Button variant="outline" nativeButton={false} render={<Link href="/integrations" />}>
            {t("ctaConnectTool")}
          </Button>
        </div>

        {pending.length > 0 ? (
          <p className="text-muted-foreground text-[12px]">
            {t("pendingLine", { count: pending.length })}{" "}
            {shownPending.map((c, i) => (
              <span key={c.slug}>
                {i > 0 ? ", " : null}
                <Link
                  href={`/collections/${c.slug}`}
                  className="text-brand font-medium underline-offset-4 hover:underline"
                >
                  {c.name}
                </Link>
              </span>
            ))}
            {pendingOverflow > 0 ? <> {t("pendingMore", { count: pendingOverflow })}</> : null}
          </p>
        ) : null}
      </div>
    </div>
  );
}
