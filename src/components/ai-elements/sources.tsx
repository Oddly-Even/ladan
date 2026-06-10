"use client";

/**
 * Adapted from AI SDK Elements' `sources` component: the project's Base UI
 * `Collapsible` + `cn` (no Radix/`@repo/shadcn-ui`), and the trigger label is a
 * prop so the caller passes a next-intl translation (the upstream Element
 * hardcodes "Used N sources"). Renders a tool result's
 * `structuredContent.citations` as a collapsible source list.
 */
import type { ComponentProps, ReactNode } from "react";
import { BookIcon, ChevronDownIcon } from "lucide-react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

export type SourcesProps = ComponentProps<typeof Collapsible>;

export function Sources({ className, ...props }: SourcesProps) {
  return <Collapsible className={cn("text-[12px]", className)} {...props} />;
}

export type SourcesTriggerProps = {
  /** Already-translated label, e.g. "Used 3 sources". */
  label: ReactNode;
  className?: string;
};

export function SourcesTrigger({ label, className }: SourcesTriggerProps) {
  return (
    <CollapsibleTrigger
      className={cn(
        "group text-muted-foreground hover:text-foreground flex items-center gap-1.5 font-medium transition-colors",
        className,
      )}
    >
      <BookIcon className="size-3.5 shrink-0" />
      <span>{label}</span>
      <ChevronDownIcon className="size-3 shrink-0 transition-transform group-aria-expanded:rotate-180" />
    </CollapsibleTrigger>
  );
}

export type SourcesContentProps = ComponentProps<typeof CollapsibleContent>;

export function SourcesContent({ className, ...props }: SourcesContentProps) {
  return <CollapsibleContent className={cn("mt-1.5 grid w-full gap-1", className)} {...props} />;
}

export type SourceProps = {
  href: string;
  title: string;
};

export function Source({ href, title }: SourceProps) {
  // App-relative URLs (the file preview/download route) are navigable too.
  const navigable = /^https?:\/\//i.test(href) || href.startsWith("/");
  return (
    <a
      className="text-muted-foreground hover:text-foreground bg-background/60 flex items-center gap-1.5 rounded p-1.5 break-all"
      href={navigable ? href : undefined}
      // ladan:// citation URIs are not navigable; show them without a link target.
      rel={navigable ? "noreferrer" : undefined}
      target={navigable ? "_blank" : undefined}
    >
      <BookIcon className="size-3 shrink-0" />
      <span className="min-w-0 font-medium">{title}</span>
    </a>
  );
}
