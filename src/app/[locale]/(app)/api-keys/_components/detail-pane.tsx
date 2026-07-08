"use client";

import { useEffect, useRef } from "react";

import { usePathname } from "@/i18n/navigation";

/**
 * The detail side of the Åtkomst master–detail view: an independent scroller
 * next to the persistent list panel. Because the panel lives in the layout, the
 * scroller ALSO survives soft navigation between grants — so we reset it to the
 * top on pathname change, or switching keys would land mid-page on the new one.
 */
export function DetailPane({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const pathname = usePathname();

  useEffect(() => {
    ref.current?.scrollTo({ top: 0 });
  }, [pathname]);

  return (
    // `overflow-x-hidden` stops wide detail content (mono URLs, chip rows) from
    // propagating min-content width up to the document — a wider-than-viewport
    // document becomes a scroll target and trackpad scrolls chain into it,
    // rubber-banding the whole page. `overscroll-contain` cuts that chaining
    // off even if some future panel does overflow.
    <div ref={ref} className="min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
      <div className="flex min-h-full flex-col px-[34px] pt-[30px] pb-10">{children}</div>
    </div>
  );
}
