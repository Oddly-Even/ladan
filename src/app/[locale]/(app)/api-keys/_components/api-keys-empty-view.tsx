"use client";

import { ChevronRight, PackageCheck } from "lucide-react";
import { useTranslations } from "next-intl";

import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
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
 * makes a knowledge space searchable in a tool), a three-node diagram in the
 * same chain grammar as the wizard and Översikt, and two entrances that both
 * lead to the one delivery dialog ("Leverera en yta" here, "Koppla ett verktyg
 * först" via Integrations). The trailing line lists the spaces waiting for
 * their first delivery so the page is never a dead end.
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
  const shownPending = pending.slice(0, MAX_PENDING_LINKS);
  const pendingOverflow = pending.length - shownPending.length;
  const firstPendingName = pending[0]?.name ?? null;

  /* Illustrative diagram, not a status strip — the nodes carry no live state,
     so the shared ChainStrip (tone icons, hrefs) is deliberately not reused. */
  const nodes = [
    {
      key: "space",
      eyebrow: t("diagramSpace"),
      value: firstPendingName ?? t("diagramSpaceFallback"),
      emphasized: false,
    },
    {
      key: "delivery",
      eyebrow: t("diagramDelivery"),
      value: t("diagramDeliveryDetail"),
      emphasized: true,
    },
    {
      key: "tool",
      eyebrow: t("diagramTool"),
      value: t("diagramToolDetail"),
      emphasized: false,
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

        <div className="flex flex-wrap items-center justify-center gap-2">
          {nodes.map((node, index) => (
            <span key={node.key} className="flex items-center gap-2">
              {index > 0 ? (
                <ChevronRight aria-hidden className="text-faint size-3.5" strokeWidth={1.75} />
              ) : null}
              <span
                className={
                  node.emphasized
                    ? "border-brand/40 bg-card grid gap-0.5 rounded-lg border px-3.5 py-2"
                    : "border-border bg-card grid gap-0.5 rounded-lg border px-3.5 py-2"
                }
              >
                <span className="text-muted-foreground font-mono text-[10px] font-medium tracking-[0.07em] uppercase">
                  {node.eyebrow}
                </span>
                <span className="text-foreground max-w-[13rem] truncate text-[12.5px] font-medium">
                  {node.value}
                </span>
              </span>
            </span>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-center gap-2">
          <NewApiKeyDialog collections={collections} triggerLabel={t("ctaDeliver")} />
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
