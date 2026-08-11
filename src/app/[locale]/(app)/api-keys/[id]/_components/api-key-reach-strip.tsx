"use client";

/**
 * Räckviddsremsan — a compact summary strip between the detail header and the
 * tab row answering "what does this key reach?": spaces → capabilities →
 * endpoints as chip segments, plus a right-aligned "Ändra under Behörighet"
 * link that jumps to the access tab via `useTabSwitch()`. Built entirely from
 * existing chip/eyelabel/card patterns; brand (soft) chips mark reach —
 * selected spaces and the linked client — neutral chips everything else.
 * Space chips are links into the collection pages, so the grant page is never
 * a dead end away from the knowledge it serves.
 *
 * Data-model note: an EMPTY collection ceiling means unrestricted, so the
 * warning chip keys on the grant actually reaching zero endpoints/tools
 * (`reachesNothing`), not on "no spaces picked".
 */
import { ArrowRight } from "lucide-react";
import { useTranslations } from "next-intl";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { useTabSwitch } from "@/components/ui/url-synced-tabs";

/** How many selected-space chips to show before collapsing into "+N till". */
const MAX_SPACE_CHIPS = 3;

const EYELABEL_CLASS =
  "text-muted-foreground shrink-0 font-mono text-[10.5px] font-medium tracking-[0.07em] uppercase";

export function ApiKeyReachStrip({
  spaces,
  knowledgeTags,
  capabilities,
  mcpToolCount,
  rest,
  linkedLabel,
  reachesNothing,
  showEditLink,
}: {
  spaces: {
    /** The selected collections (empty when unrestricted); chips link to each yta. */
    items: { name: string; slug: string }[];
    total: number;
  };
  /** The grant's content-tag slice (avgränsning), resolved to labels; empty = no slice. */
  knowledgeTags: { key: string; label: string }[];
  /** Capability ceiling (ids); null ⇒ every capability. */
  capabilities: string[] | null;
  /** Effective tool count over MCP, or null when the grant has no MCP surface. */
  mcpToolCount: number | null;
  rest: boolean;
  /** Display name of the provisioned integration ("Eneo"/"OpenWebUI"), or null. */
  linkedLabel: string | null;
  /** The grant authenticates but reaches zero endpoints/tools. */
  reachesNothing: boolean;
  /** Hidden for chat grants — their access tab is a read-only notice. */
  showEditLink: boolean;
}) {
  const t = useTranslations("ApiKeys");
  const switchTab = useTabSwitch();

  const unrestricted = spaces.items.length === 0;
  const selectedCount = unrestricted ? spaces.total : spaces.items.length;
  const shownSpaces = spaces.items.slice(0, MAX_SPACE_CHIPS);
  const overflowCount = spaces.items.length - shownSpaces.length;
  const outsideCount = unrestricted ? 0 : spaces.total - spaces.items.length;

  const capabilityChips =
    capabilities === null ? null : capabilities.map((cap) => t(`scope.capabilityShort.${cap}`));

  const endpointChips: React.ReactNode[] = [];
  if (mcpToolCount !== null) {
    endpointChips.push(
      <Badge key="mcp" variant="neutral" className="font-mono text-[11px]">
        {t("reach.mcpChip", { count: mcpToolCount })}
      </Badge>,
    );
  }
  if (rest) {
    endpointChips.push(
      <Badge key="rest" variant="neutral" className="font-mono text-[11px]">
        {t("reach.restChip")}
      </Badge>,
    );
  }
  if (linkedLabel) {
    endpointChips.push(
      <Badge key="linked" variant="soft" className="font-mono text-[11px]">
        {t("reach.linkedChip", { label: linkedLabel })}
      </Badge>,
    );
  }

  return (
    <Card role="group" aria-label={t("reach.title")} className="mb-4 grid gap-2 px-4 py-3">
      <div className="flex items-baseline justify-between gap-3">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="text-foreground text-[13px] font-semibold">{t("reach.title")}</span>
          <span className="text-muted-foreground truncate text-[12px]">{t("reach.subtitle")}</span>
        </span>
        {showEditLink && switchTab ? (
          <button
            type="button"
            onClick={() => switchTab("access")}
            className="text-brand hover:text-brand-strong focus-visible:ring-brand-ring inline-flex shrink-0 items-center gap-1 rounded-sm text-[12.5px] font-medium underline-offset-4 transition-colors hover:underline focus-visible:ring-[3px] focus-visible:outline-none"
          >
            {t("reach.editLink")}
            <ArrowRight className="size-3" aria-hidden />
          </button>
        ) : null}
      </div>

      {/* Three segments separated by arrows. The row WRAPS at narrow width —
          no inner scroll: a scrollable strip invites stray vertical/elastic
          scrolling (and classic macOS scrollbars would draw a bar over the
          chips). */}
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <span className={EYELABEL_CLASS}>
          {t("reach.surfacesLabel")} ·{" "}
          {t("reach.surfacesCount", { selected: selectedCount, total: spaces.total })}
        </span>
        {reachesNothing ? (
          <Badge variant="warning" className="shrink-0 text-[11px]">
            {t("reach.emptyWarning")}
          </Badge>
        ) : unrestricted ? (
          <Badge
            variant="soft"
            className="shrink-0 font-mono text-[11px]"
            render={<Link href="/collections" />}
          >
            {t("panel.allCollections")}
          </Badge>
        ) : (
          <>
            {shownSpaces.map(({ name, slug }) => (
              <Badge
                key={slug}
                variant="soft"
                className="shrink-0 font-mono text-[11px]"
                render={<Link href={`/collections/${slug}`} />}
              >
                {name}
              </Badge>
            ))}
            {overflowCount > 0 ? (
              <Badge variant="soft" className="shrink-0 font-mono text-[11px]">
                {t("reach.moreSelected", { count: overflowCount })}
              </Badge>
            ) : null}
            {outsideCount > 0 ? (
              <Badge
                variant="outline"
                className="text-muted-foreground shrink-0 font-mono text-[11px]"
              >
                {t("reach.outside", { count: outsideCount })}
              </Badge>
            ) : null}
          </>
        )}

        {/* The tag slice refines räckvidden within the spaces — teal keeps the
            categorical-tag identity distinct from the brand space chips. */}
        {knowledgeTags.length > 0 ? (
          <>
            <span className={EYELABEL_CLASS}>{t("reach.sliceLabel")}</span>
            {knowledgeTags.map(({ key, label }) => (
              <Badge
                key={key}
                variant="outline"
                className="border-tag/25 bg-tag-muted text-tag shrink-0 font-mono text-[11px]"
              >
                {label}
              </Badge>
            ))}
          </>
        ) : null}

        <ArrowRight className="text-faint size-3.5 shrink-0" aria-hidden />

        <span className={EYELABEL_CLASS}>{t("reach.capabilitiesLabel")}</span>
        {capabilityChips === null ? (
          <Badge variant="neutral" className="shrink-0 font-mono text-[11px]">
            {t("panel.allCapabilities")}
          </Badge>
        ) : (
          capabilityChips.map((label) => (
            <Badge key={label} variant="neutral" className="shrink-0 font-mono text-[11px]">
              {label}
            </Badge>
          ))
        )}

        {endpointChips.length > 0 ? (
          <>
            <ArrowRight className="text-faint size-3.5 shrink-0" aria-hidden />
            <span className={EYELABEL_CLASS}>{t("reach.endpointsLabel")}</span>
            {endpointChips}
          </>
        ) : null}
      </div>
    </Card>
  );
}
