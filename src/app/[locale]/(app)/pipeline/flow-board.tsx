"use client";

import { useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { AlertTriangle, ArrowUpRight, Blocks } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import type { FlowData } from "@/lib/chain/flow-data";

type Selection = {
  lane: "sources" | "spaces" | "deliveries" | "tools" | "service";
  id: string;
} | null;

/** Legibility cap per lane — beyond it the lane links to its plane page. */
const LANE_CAP = 40;

/**
 * Fixed-lane pipeline board. Selection dims everything not transitively
 * connected to the selected card — connection is shown by focus, not by drawn
 * edges, which stays legible at realistic municipal scale (5–50 per lane).
 *
 * Doubles as the system map: each lane header carries a persistent one-line
 * hint ("what belongs here"), and an empty lane explains itself with a CTA
 * into the page where the missing object is created (`showCtas` gates the
 * CTAs to roles that can actually act — viewers get the explanation only).
 */
export function FlowBoard({ data, showCtas = false }: { data: FlowData; showCtas?: boolean }) {
  const t = useTranslations("Pipeline");
  const [selection, setSelection] = useState<Selection>(null);
  const boardRef = useRef<HTMLDivElement>(null);

  const connected = useMemo(() => {
    if (!selection) return null;
    const spaceIds = new Set<string>();
    const sourceIds = new Set<string>();
    const deliveryIds = new Set<string>();
    const toolKeys = new Set<string>();

    const reaches = (d: FlowData["deliveries"][number], spaceId: string) =>
      d.spaceIds.length === 0 || d.spaceIds.includes(spaceId);

    // Resolve the selection to a seed set of spaces (the pipeline's hub lane),
    // then expand outward in both directions.
    if (selection.lane === "service") {
      // The service lens: seed with exactly the service's declared chain — its
      // channel grants and knowledge spaces — then let the outward expansion
      // below light the sources and tools that serve them. The deliveries lane
      // stays clamped to the service's own channels.
      const service = data.services.find((s) => s.id === selection.id);
      if (service) {
        for (const id of service.deliveryIds) {
          deliveryIds.add(id);
          const delivery = data.deliveries.find((d) => d.id === id);
          if (delivery?.toolKey) toolKeys.add(delivery.toolKey);
        }
        for (const id of service.spaceIds) spaceIds.add(id);
      }
    } else if (selection.lane === "sources") {
      const source = data.sources.find((s) => s.id === selection.id);
      if (source) {
        sourceIds.add(source.id);
        spaceIds.add(source.collectionId);
      }
    } else if (selection.lane === "spaces") {
      spaceIds.add(selection.id);
    } else if (selection.lane === "deliveries") {
      const delivery = data.deliveries.find((d) => d.id === selection.id);
      if (delivery) {
        deliveryIds.add(delivery.id);
        if (delivery.toolKey) toolKeys.add(delivery.toolKey);
        const inCeiling =
          delivery.spaceIds.length === 0 ? data.spaces.map((s) => s.id) : delivery.spaceIds;
        for (const id of inCeiling) spaceIds.add(id);
      }
    } else {
      toolKeys.add(selection.id);
      for (const d of data.deliveries) {
        if (d.toolKey !== selection.id) continue;
        deliveryIds.add(d.id);
        const inCeiling = d.spaceIds.length === 0 ? data.spaces.map((s) => s.id) : d.spaceIds;
        for (const id of inCeiling) spaceIds.add(id);
      }
    }

    // Expand outward from the seed spaces — but never back down INTO the lane
    // the selection came from: a selected source lights its space and what
    // serves it, not its siblings in the same space (spaces → their sources
    // only applies when the selection sits downstream of the sources lane).
    if (selection.lane !== "sources") {
      for (const s of data.sources) if (spaceIds.has(s.collectionId)) sourceIds.add(s.id);
    }
    if (
      selection.lane !== "deliveries" &&
      selection.lane !== "tools" &&
      selection.lane !== "service"
    ) {
      for (const d of data.deliveries) {
        if ([...spaceIds].some((id) => reaches(d, id))) {
          deliveryIds.add(d.id);
          if (d.toolKey) toolKeys.add(d.toolKey);
        }
      }
    }
    return { spaceIds, sourceIds, deliveryIds, toolKeys };
  }, [selection, data]);

  function toggle(lane: NonNullable<Selection>["lane"], id: string) {
    const isDeselect = selection?.lane === lane && selection.id === id;
    setSelection(isDeselect ? null : { lane, id });
    // Connected cards float to the lane tops — follow them, or a selection made
    // far down the page shows nothing but dimmed cards.
    if (!isDeselect) {
      requestAnimationFrame(() => {
        boardRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
      });
    }
  }

  // With a selection active, float connected cards to the top of each lane
  // (stable sort keeps the base order within each half) — dimming alone hides
  // connections that sit below the fold in a long lane.
  function floatConnected<T>(items: T[], isConnected: ((item: T) => boolean) | null): T[] {
    if (!isConnected) return items;
    return [...items].sort((a, b) => Number(isConnected(b)) - Number(isConnected(a)));
  }
  const sources = floatConnected(
    data.sources,
    connected && ((s: FlowData["sources"][number]) => connected.sourceIds.has(s.id)),
  );
  const spaces = floatConnected(
    data.spaces,
    connected && ((s: FlowData["spaces"][number]) => connected.spaceIds.has(s.id)),
  );
  const deliveries = floatConnected(
    data.deliveries,
    connected && ((d: FlowData["deliveries"][number]) => connected.deliveryIds.has(d.id)),
  );
  const tools = floatConnected(
    data.tools,
    connected && ((tool: FlowData["tools"][number]) => connected.toolKeys.has(tool.key)),
  );

  const laneClass = "grid content-start gap-1.5";

  // The topic altitude: when the selection is about reach (a space, delivery,
  // or tool), the sources lane shows the connected spaces' mined topics — a
  // bounded content map — instead of an unbounded list of source cards.
  // Selecting a SOURCE keeps the raw source view (the card must stay visible),
  // and spaces without mined topics fall back to their sources.
  const spaceById = new Map(data.spaces.map((s) => [s.id, s]));
  const topicCards =
    connected && selection && selection.lane !== "sources"
      ? data.topics.filter((topic) => connected.spaceIds.has(topic.spaceId))
      : [];
  const showTopics = topicCards.length > 0;

  return (
    <div className="grid gap-3">
      {data.services.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-muted-foreground mr-1 text-[11.5px] font-medium tracking-wide uppercase">
            {t("serviceLens.label")}
          </span>
          {data.services.map((service) => {
            const active = selection?.lane === "service" && selection.id === service.id;
            return (
              <button
                key={service.id}
                type="button"
                aria-pressed={active}
                onClick={() => toggle("service", service.id)}
                className={cn(
                  "inline-flex h-6 items-center gap-1 rounded-full border px-2.5 text-[11.5px] transition-colors",
                  active
                    ? "border-brand bg-brand-muted text-brand-strong font-medium"
                    : "border-border text-muted-foreground hover:text-foreground hover:bg-surface-2",
                )}
              >
                <Blocks className="size-3" strokeWidth={1.75} aria-hidden />
                <span className="max-w-40 truncate">{service.name}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      <div ref={boardRef} className="grid scroll-mt-16 gap-4 md:grid-cols-2 xl:grid-cols-4">
        {showTopics ? (
          <Lane
            title={t("lanes.topics")}
            hint={t("lanes.hint.sources")}
            count={topicCards.length}
            connectedCount={null}
            moreHref="/sources"
            moreLabel={t("more", { count: Math.max(0, topicCards.length - LANE_CAP) })}
            emptyLabel={t("empty.sources")}
            className={laneClass}
          >
            {topicCards.slice(0, LANE_CAP).map((topic) => {
              const space = spaceById.get(topic.spaceId);
              return (
                <TopicCard
                  key={topic.id}
                  label={topic.label}
                  sub={`${t("topicDocs", { count: topic.docCount })}${
                    connected && connected.spaceIds.size > 1 && space ? ` · ${space.name}` : ""
                  }`}
                  href={space ? `/collections/${space.slug}` : "/collections"}
                />
              );
            })}
          </Lane>
        ) : (
          <Lane
            title={t("lanes.sources")}
            hint={t("lanes.hint.sources")}
            count={data.sources.length}
            connectedCount={connected ? connected.sourceIds.size : null}
            moreHref="/sources"
            moreLabel={t("more", { count: Math.max(0, data.sources.length - LANE_CAP) })}
            emptyLabel={t("empty.sources")}
            emptyCta={showCtas ? { href: "/sources", label: t("empty.sourcesCta") } : null}
            className={laneClass}
          >
            {sources.slice(0, LANE_CAP).map((source) => (
              <FlowCard
                key={source.id}
                title={source.name}
                sub={t(`kind.${source.kind}`)}
                href={`/sources/${source.id}`}
                openLabel={t("open")}
                warning={source.attention}
                selected={selection?.lane === "sources" && selection.id === source.id}
                dimmed={connected !== null && !connected.sourceIds.has(source.id)}
                onSelect={() => toggle("sources", source.id)}
              />
            ))}
          </Lane>
        )}

        <Lane
          title={t("lanes.spaces")}
          hint={t("lanes.hint.spaces")}
          count={data.spaces.length}
          connectedCount={connected ? connected.spaceIds.size : null}
          moreHref="/collections"
          moreLabel={t("more", { count: Math.max(0, data.spaces.length - LANE_CAP) })}
          emptyLabel={t("empty.spaces")}
          emptyCta={showCtas ? { href: "/collections", label: t("empty.spacesCta") } : null}
          className={laneClass}
        >
          {spaces.slice(0, LANE_CAP).map((space) => (
            <FlowCard
              key={space.id}
              title={space.name}
              sub={space.slug}
              href={`/collections/${space.slug}`}
              openLabel={t("open")}
              selected={selection?.lane === "spaces" && selection.id === space.id}
              dimmed={connected !== null && !connected.spaceIds.has(space.id)}
              onSelect={() => toggle("spaces", space.id)}
            />
          ))}
        </Lane>

        <Lane
          title={t("lanes.deliveries")}
          hint={t("lanes.hint.deliveries")}
          count={data.deliveries.length}
          connectedCount={connected ? connected.deliveryIds.size : null}
          moreHref="/api-keys"
          moreLabel={t("more", { count: Math.max(0, data.deliveries.length - LANE_CAP) })}
          emptyLabel={t("empty.deliveries")}
          emptyCta={showCtas ? { href: "/api-keys", label: t("empty.deliveriesCta") } : null}
          className={laneClass}
        >
          {deliveries.slice(0, LANE_CAP).map((delivery) => (
            <FlowCard
              key={delivery.id}
              title={delivery.name}
              sub={
                delivery.spaceIds.length === 0
                  ? t("allSpaces")
                  : t("spaceCount", { count: delivery.spaceIds.length })
              }
              href={`/api-keys/${delivery.id}`}
              openLabel={t("open")}
              selected={selection?.lane === "deliveries" && selection.id === delivery.id}
              dimmed={connected !== null && !connected.deliveryIds.has(delivery.id)}
              onSelect={() => toggle("deliveries", delivery.id)}
            />
          ))}
        </Lane>

        <Lane
          title={t("lanes.tools")}
          hint={t("lanes.hint.tools")}
          count={data.tools.length}
          connectedCount={connected ? connected.toolKeys.size : null}
          moreHref="/api-keys"
          moreLabel={t("more", { count: Math.max(0, data.tools.length - LANE_CAP) })}
          emptyLabel={t("empty.tools")}
          emptyCta={showCtas ? { href: "/integrations", label: t("empty.toolsCta") } : null}
          className={laneClass}
        >
          {tools.slice(0, LANE_CAP).map((tool) => (
            <FlowCard
              key={tool.key}
              title={tool.label}
              sub={tool.vendor}
              href={tool.href}
              openLabel={t("open")}
              selected={selection?.lane === "tools" && selection.id === tool.key}
              dimmed={connected !== null && !connected.toolKeys.has(tool.key)}
              onSelect={() => toggle("tools", tool.key)}
            />
          ))}
        </Lane>
      </div>
    </div>
  );
}

function Lane({
  title,
  hint,
  count,
  connectedCount,
  moreHref,
  moreLabel,
  emptyLabel,
  emptyCta,
  className,
  children,
}: {
  title: string;
  /** Persistent one-line teaching hint under the lane header — always visible, no client state. */
  hint: string;
  count: number;
  /** Connected cards in this lane while a selection is active; null otherwise. */
  connectedCount: number | null;
  moreHref: string;
  moreLabel: string;
  emptyLabel: string;
  /** Shown under the empty label; omit for roles that can't create the object. */
  emptyCta?: { href: string; label: string } | null;
  className: string;
  children: React.ReactNode;
}) {
  return (
    <section className={className} aria-label={title}>
      <div className="grid gap-0.5 px-0.5 pb-1.5">
        <div className="flex items-baseline gap-1.5 font-mono text-[10.5px] font-medium tracking-[0.07em] uppercase">
          <span className="text-muted-foreground">{title}</span>
          <span className="text-faint tabular-nums">
            {connectedCount !== null ? `${connectedCount} / ${count}` : count}
          </span>
        </div>
        <p className="text-muted-foreground text-[11.5px] leading-snug">{hint}</p>
      </div>
      {count === 0 ? (
        <div className="grid gap-1 px-0.5">
          <p className="text-muted-foreground text-[12px]">{emptyLabel}</p>
          {emptyCta ? (
            <Link
              href={emptyCta.href}
              className="text-brand hover:text-brand-strong w-fit text-[12.5px] font-medium underline-offset-4 hover:underline"
            >
              {emptyCta.label}
            </Link>
          ) : null}
        </div>
      ) : (
        children
      )}
      {count > LANE_CAP ? (
        <Link
          href={moreHref}
          className="text-muted-foreground hover:text-foreground px-0.5 pt-1 text-[11.5px] underline-offset-4 hover:underline"
        >
          {moreLabel}
        </Link>
      ) : null}
    </section>
  );
}

/** Read-only aggregate card (a mined topic) — links to its space, no selection. */
function TopicCard({ label, sub, href }: { label: string; sub: string; href: string }) {
  return (
    <Link
      href={href}
      className="border-border bg-card hover:border-border-strong focus-visible:ring-brand-ring grid gap-0.5 rounded-lg border px-3 py-2 transition-colors outline-none focus-visible:ring-[3px]"
    >
      <span className="text-foreground truncate text-[12.5px] leading-tight font-medium">
        {label}
      </span>
      <span className="text-muted-foreground truncate text-[11px] leading-tight">{sub}</span>
    </Link>
  );
}

function FlowCard({
  title,
  sub,
  href,
  openLabel,
  warning = false,
  selected,
  dimmed,
  onSelect,
}: {
  title: string;
  sub: string;
  href: string;
  openLabel: string;
  warning?: boolean;
  selected: boolean;
  dimmed: boolean;
  onSelect: () => void;
}) {
  return (
    <div
      className={cn(
        "border-border bg-card group flex items-center justify-between gap-2 rounded-lg border px-3 py-2 transition-opacity",
        selected && "ring-brand-ring ring-[3px]",
        dimmed && "opacity-35",
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        className="focus-visible:ring-brand-ring grid min-w-0 flex-1 gap-0.5 rounded-sm text-left outline-none focus-visible:ring-[3px]"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {warning ? (
            <AlertTriangle
              aria-hidden
              className="text-warning size-3 shrink-0"
              strokeWidth={1.75}
            />
          ) : null}
          <span className="text-foreground truncate text-[12.5px] leading-tight font-medium">
            {title}
          </span>
        </span>
        <span className="text-muted-foreground truncate text-[11px] leading-tight">{sub}</span>
      </button>
      <Link
        href={href}
        aria-label={`${openLabel}: ${title}`}
        className="text-muted-foreground hover:text-foreground shrink-0 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
      >
        <ArrowUpRight className="size-3.5" aria-hidden strokeWidth={1.75} />
      </Link>
    </div>
  );
}
