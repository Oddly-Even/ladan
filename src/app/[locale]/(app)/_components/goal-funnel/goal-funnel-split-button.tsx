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
  size = "default",
}: {
  children: React.ReactNode;
  /** Optional mono header above the menu items (e.g. "Skapa åtkomst"). */
  menuLabel?: string;
  /** Optional plain path; omit when the main button already covers "blank". */
  blankItem?: SplitBlankItem;
  /** Match the caret to a compact (`sm`) main button. */
  size?: "default" | "sm";
}) {
  const t = useTranslations("GoalFunnel");
  const funnel = useGoalFunnel();
  if (!funnel.canUse) return <>{children}</>;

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
        <DropdownMenuContent align="end" sideOffset={6} className="w-66 p-[5px]">
          {menuLabel ? (
            <div className="text-muted-foreground px-2.5 pt-1.5 pb-1 font-mono text-[10.5px] tracking-[0.1em] uppercase">
              {menuLabel}
            </div>
          ) : null}
          {blankItem ? (
            <>
              <SplitMenuItem
                icon={blankItem.icon}
                title={blankItem.label}
                description={blankItem.description}
                onSelect={blankItem.onSelect}
                tone="plain"
              />
              <DropdownMenuSeparator />
            </>
          ) : null}
          <SplitMenuItem
            icon={<Sparkles />}
            title={t("menuItem")}
            description={t("menuItemDescription")}
            onSelect={() => funnel.open()}
            tone="brand"
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  );
}

function SplitMenuItem({
  icon,
  title,
  description,
  onSelect,
  tone,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  onSelect: () => void;
  tone: "brand" | "plain";
}) {
  return (
    <DropdownMenuItem onClick={onSelect} className="items-start gap-3 px-[11px] py-[9px]">
      <span
        className={cn(
          "mt-px grid size-[30px] shrink-0 place-items-center rounded-lg [&_svg]:size-[17px]",
          tone === "brand" ? "bg-brand-muted text-brand" : "bg-surface-sunken text-foreground/75",
        )}
      >
        {icon}
      </span>
      <span className="grid gap-0.5">
        <span className="text-[14.5px] leading-tight font-semibold tracking-[-0.005em]">
          {title}
        </span>
        <span className="text-muted-foreground text-[12.5px] leading-snug">{description}</span>
      </span>
    </DropdownMenuItem>
  );
}
