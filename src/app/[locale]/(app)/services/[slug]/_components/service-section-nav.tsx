"use client";

/**
 * Sticky section nav with scrollspy for the service page — honest wayfinding
 * instead of tab-lookalikes: it tells you where you are while you scroll and
 * jumps on click. Docks right under the h-12 topbar (the page scrolls the
 * window). Active state is brand-colored (wayfinding, per the design system).
 */
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/** Keep in sync with the topbar height (h-12) + this nav's own height. */
const TOP_OFFSET_PX = 48;

export function ServiceSectionNav({
  sections,
  ariaLabel,
}: {
  sections: { id: string; label: string }[];
  ariaLabel: string;
}) {
  const [active, setActive] = useState(sections[0]?.id ?? "");
  // Click sets the target immediately; the observer holds off until the smooth
  // scroll lands so the highlight doesn't stutter through passing sections.
  const clickLock = useRef(false);
  const clickLockTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const visible = new Map<string, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) visible.set(entry.target.id, entry.boundingClientRect.top);
          else visible.delete(entry.target.id);
        }
        if (clickLock.current) return;
        // Bottom of page: the last section may never dominate the viewport.
        const doc = document.documentElement;
        if (window.innerHeight + window.scrollY >= doc.scrollHeight - 4) {
          const last = sections[sections.length - 1];
          if (last) setActive(last.id);
          return;
        }
        // Otherwise: the topmost visible section wins.
        let bestId: string | null = null;
        let bestTop = Infinity;
        for (const [id, top] of visible) {
          if (top < bestTop) {
            bestTop = top;
            bestId = id;
          }
        }
        if (bestId) setActive(bestId);
      },
      // Ignore the band behind the topbar + nav; bias to the upper viewport.
      { rootMargin: `-${TOP_OFFSET_PX + 44}px 0px -55% 0px` },
    );
    for (const section of sections) {
      const el = document.getElementById(section.id);
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, [sections]);

  function onClick(event: React.MouseEvent<HTMLAnchorElement>, id: string) {
    const el = document.getElementById(id);
    if (!el) return; // fall back to default anchor behavior
    event.preventDefault();
    setActive(id);
    clickLock.current = true;
    if (clickLockTimer.current) clearTimeout(clickLockTimer.current);
    clickLockTimer.current = setTimeout(() => {
      clickLock.current = false;
    }, 800);
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
    // Move focus with the viewport, or keyboard and screen-reader users scroll
    // the page while their cursor stays in the nav and the next Tab walks the
    // remaining nav items instead of the section they just asked for. The
    // sections carry tabIndex={-1} so they can receive focus without entering
    // the tab order. preventScroll keeps the smooth scroll above from jumping.
    el.focus({ preventScroll: true });
    history.replaceState(null, "", `#${id}`);
  }

  return (
    <nav
      aria-label={ariaLabel}
      // z-[9] is deliberate, not arbitrary: this docks directly beneath the
      // app topbar, which is z-10, and must stay under it while floating over
      // page content.
      className="bg-background/95 border-border-subtle sticky top-12 z-[9] -mx-1 flex flex-wrap gap-1 border-b px-1 py-2 backdrop-blur"
    >
      {sections.map(({ id, label }) => {
        const isActive = id === active;
        return (
          <a
            key={id}
            href={`#${id}`}
            aria-current={isActive ? "location" : undefined}
            onClick={(event) => onClick(event, id)}
            className={cn(
              "rounded-md px-3 py-1.5 text-[13px] font-medium transition-colors",
              isActive
                ? "text-brand bg-brand-muted/60"
                : "text-muted-foreground hover:text-foreground hover:bg-surface-2",
            )}
          >
            {label}
          </a>
        );
      })}
    </nav>
  );
}
