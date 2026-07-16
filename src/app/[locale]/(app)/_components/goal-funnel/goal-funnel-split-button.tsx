"use client";

/**
 * Wraps a page's primary "create" button with an attached caret that opens the
 * goal funnel — so "Bygg från ändamål" is one click away on the create surfaces
 * without disturbing the plain create action. Renders the children alone (no
 * caret) when the funnel is unavailable, so callers can wrap unconditionally.
 *
 * The caret menu is docked under the button group (right-aligned, 6px offset)
 * and uses the shared menu recipe: a compact surface with icon-tray items
 * (title + description). Callers may pass an optional `menuLabel` header and a
 * `blankItem` for the plain "start from a blank form" path, so a single AI item
 * is never alone — see the "Split-knapp (Ny åtkomst, utfälld)" design handoff.
 */
import { useTranslations } from "next-intl";
import { ChevronDown, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useGoalFunnel } from "./goal-funnel-context";

/** The plain "start from a blank form" alternative shown above the AI path. */
export type SplitBlankItem = {
  icon: React.ReactNode;
  label: string;
  description: string;
  onSelect: () => void;
};

export function GoalFunnelSplitButton({
  children,
  menuLabel,
  blankItem,
  funnelItem,
  funnelFirst = false,
  size = "default",
}: {
  children: React.ReactNode;
  /** Optional mono header above the menu items (e.g. "Skapa åtkomst"). */
  menuLabel?: string;
  /** Optional plain path; omit when the main button already covers "blank". */
  blankItem?: SplitBlankItem;
  /** Surface-specific copy for the funnel item; defaults to the shared one. */
  funnelItem?: { label: string; description: string; badge?: string };
  /** Put the funnel item on top (when the main button IS the funnel path). */
  funnelFirst?: boolean;
  /** Match the caret to a compact (`sm`) main button. */
  size?: "default" | "sm";
}) {
  const t = useTranslations("GoalFunnel");
  const funnel = useGoalFunnel();
  if (!funnel.canUse) return <>{children}</>;

  const funnelMenuItem = (
    <SplitMenuItem
      icon={<Sparkles />}
      title={funnelItem?.label ?? t("menuItem")}
      description={funnelItem?.description ?? t("menuItemDescription")}
      badge={funnelItem?.badge}
      onSelect={() => funnel.open()}
      tone="brand"
    />
  );
  const blankMenuItem = blankItem ? (
    <SplitMenuItem
      icon={blankItem.icon}
      title={blankItem.label}
      description={blankItem.description}
      onSelect={blankItem.onSelect}
      tone="plain"
    />
  ) : null;

  return (
    <ButtonGroup>
      {children}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              size={size === "sm" ? "icon-sm" : "icon"}
              aria-label={t("splitMenuAria")}
            />
          }
        >
          <ChevronDown className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" sideOffset={6} className="w-80 p-[5px]">
          {menuLabel ? (
            <div className="text-muted-foreground px-2.5 pt-1.5 pb-1 font-mono text-[10.5px] tracking-[0.1em] uppercase">
              {menuLabel}
            </div>
          ) : null}
          {funnelFirst ? (
            <>
              {funnelMenuItem}
              {blankMenuItem ? (
                <>
                  <DropdownMenuSeparator />
                  {blankMenuItem}
                </>
              ) : null}
            </>
          ) : (
            <>
              {blankMenuItem ? (
                <>
                  {blankMenuItem}
                  <DropdownMenuSeparator />
                </>
              ) : null}
              {funnelMenuItem}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  );
}

function SplitMenuItem({
  icon,
  title,
  description,
  badge,
  onSelect,
  tone,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  /** Small mono tag after the title (e.g. "Rekommenderas"). */
  badge?: string;
  onSelect: () => void;
  tone: "brand" | "plain";
}) {
  return (
    <DropdownMenuItem
      onClick={onSelect}
      className="items-start gap-3 px-[11px] py-[9px] whitespace-normal"
    >
      <span
        className={cn(
          "mt-px grid size-[30px] shrink-0 place-items-center rounded-lg [&_svg]:size-[17px]",
          tone === "brand" ? "bg-brand-muted text-brand" : "bg-surface-sunken text-foreground/75",
        )}
      >
        {icon}
      </span>
      <span className="grid min-w-0 gap-0.5">
        <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[14.5px] leading-tight font-semibold tracking-[-0.005em]">
          {title}
          {badge ? (
            <span className="bg-brand-muted text-brand rounded-sm px-1.5 py-px font-mono text-[9.5px] tracking-[0.08em] uppercase">
              {badge}
            </span>
          ) : null}
        </span>
        <span className="text-muted-foreground text-[12.5px] leading-snug">{description}</span>
      </span>
    </DropdownMenuItem>
  );
}
